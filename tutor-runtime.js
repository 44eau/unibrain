/* Shared pure (DOM-free) tutor/marking helpers. Single source of truth for the Notes Crawler app and the website.
   Canonical file: .notes-crawler/tutor-runtime.js (copied to app web/ and the published site). Plain script: declares globals. */
function tutorQuestionParts(question) {
  const text = question.trim().replace(/\s+(?=\(\d+\)\s|\d+[.)]\s)/g, '\n');
  const numbered = /^\s*(?:\(\d+\)|\d+[.)]|\([a-z]\)|[a-z][.)]|[-*•])\s+/i;
  const parts = [];
  for (const line of text.split('\n').filter(line => line.trim())) {
    if (!parts.length || numbered.test(line)) parts.push(line.trim().replace(numbered, ''));
    else parts[parts.length - 1] += '\n' + line.trim();
  }
  return parts;
}

function tutorQuestionFingerprint(part) {
  const text = part.toLowerCase().replace(/[\s?!.,*_`]/gu, '');
  let hash = 2166136261;
  for (const c of text) hash = Math.imul(hash ^ c.codePointAt(0), 16777619);
  return (hash >>> 0).toString(36);
}

function tutorQuestionHistory(sessions, saved, readQuestion) {
  const history = { ...saved };
  for (const s of Object.values(sessions)) {
    const old = history[s.id];
    const turns = { ...old?.turns };
    for (const [i, message] of (s.msgs || []).entries()) {
      if (message.role !== 'assistant') continue;
      const index = (s.msgOffset || 0) + i;
      if (turns[index]) continue;
      const question = readQuestion(message)?.question;
      if (question) turns[index] = [message.questionAt || (s.created || 0) + index / 1000,
        tutorQuestionParts(question).map(tutorQuestionFingerprint)];
      else if (message.brainGrade === 'solved') turns[index] = [message.questionAt || (s.created || 0) + index / 1000, []];
    }
    if (Object.keys(turns).length) history[s.id] = { mod: s.mod, turns };
  }
  return history;
}

function tutorMergeQuestionHistory(local, remote) {
  const merged = { ...local };
  for (const [id, session] of Object.entries(remote || {})) {
    if (!session || typeof session.mod !== 'string' || !session.turns || typeof session.turns !== 'object') continue;
    merged[id] = { mod: session.mod, turns: { ...session.turns, ...merged[id]?.turns } };
  }
  return merged;
}

function tutorQuestionNumbers(history, session) {
  const events = [];
  for (const [id, entry] of Object.entries(history)) {
    if (entry.mod !== session.mod) continue;
    for (const [index, turn] of Object.entries(entry.turns)) {
      if (Array.isArray(turn) && Number.isFinite(turn[0]) && Array.isArray(turn[1]))
        events.push({ id, index: +index, time: turn[0], parts: turn[1] });
    }
  }
  events.sort((a, b) => a.time - b.time || (a.id < b.id ? -1 : a.id > b.id ? 1 : a.index - b.index));
  const previous = new Map(), numbers = {};
  let count = 0;
  for (const { id, index, parts } of events) {
    const last = previous.get(id) || new Map(), current = new Map();
    const labels = parts.map(part => {
      const number = last.get(part) || ++count;
      current.set(part, number);
      return number;
    });
    previous.set(id, current);
    if (id === session.id) numbers[index - (session.msgOffset || 0)] = labels;
  }
  return numbers;
}

function tutorLabelledQuestion(question, numbers, markdown) {
  const parts = tutorQuestionParts(question);
  if (!numbers?.length || numbers.length !== parts.length) return markdown(question);
  return parts.map((part, i) =>
    '<p><strong>Question ' + numbers[i] + '</strong></p>' + markdown(part)).join('');
}

function tutorWithoutRepeatedQuestion(text, question) {
  const parts = tutorQuestionParts(question);
  if (!parts.length) return text;
  const plain = s => s.trim().replace(/^(?:\d+[.)]|\(\d+\)|[-*•])\s+/, '')
    .replace(/\*\*/g, '').replace(/\s+/g, ' ').replace(/[‐‑–]/g, '-').trim();
  const wanted = parts.map(plain);
  const lines = text.split('\n');
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) { fenced = !fenced; continue; }
    if (fenced || plain(lines[i]) !== wanted[0]) continue;
    let end = i;
    const matched = wanted.every((part, index) => {
      if (index) do { end++; } while (end < lines.length && !lines[end].trim());
      return end < lines.length && plain(lines[end]) === part;
    });
    if (!matched) continue;
    for (let row = i; row <= end; row++) lines[row] = '';
    i = end;
  }
  return lines.join('\n');
}

function tutorWithoutVisibleQuestion(text) {
  // Preserve the rest of the reply, including its source and any figures.
  return text.replace(/^[ \t]*(?:#{1,6}\s+)?(?:\*\*)?(?:questions?|quick check|question for you)(?:\*\*)?\s*[:?]?(?:\*\*)?[ \t]*\n(?:(?!^[ \t]*(?:#{1,6}\s|\*\*[^*\n]+\*\*[ \t]*$|---+$|(?:\*\*)?Source:|```))[^\n]*(?:\n|$))*/gim, block => block.replace(/[^\n]/g, ' '));
}

function tutorVisibleCheck(text) {
  // Some saved replies ask the question in Markdown without the structured block.
  const lines = text.replace(/```[\s\S]*?(?:```|$)/g, '').split('\n');
  const heading = /^(?:#{1,6}\s+)?(?:\*\*)?(?:questions?|quick check|question for you)(?:\*\*)?\s*[:?]?\s*(?:\*\*)?$/i;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!heading.test(lines[i].trim())) continue;
    const parts = [];
    for (const line of lines.slice(i + 1)) {
      const item = line.trim();
      if (/^(?:#{1,6}\s|\*\*[^*]+\*\*$|---+$|(?:\*\*)?Source:)/i.test(item)) break;
      if (item) parts.push(item);
    }
    const question = parts.join('\n').replace(/^[-*]\s+(?=[^\n]*$)/, '');
    if (question && question.length <= 1600 && !/^[*_-]*(?:none\b|no questions\b|please upload\b)/i.test(question)) {
      return { question, options: [] };
    }
    return null;
  }
  const boundary = lines.findIndex(line => /^(?:#{1,6}\s+)?(?:\*\*)?Next step(?:\*\*)?[:.]?$/i.test(line.trim()));
  if (boundary > 0) {
    const items = [];
    for (let i = boundary - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (!line || /^---+$/.test(line)) continue;
      if (!/^\d+[.)]\s/.test(line)) break;
      items.unshift(line);
    }
    if (items.length && items.every(line => /^(?:\d+[.)]\s+)(?:write|state|explain|calculate|find|give|what|why|how|define|name|identify|determine|describe|show|convert)\b/i.test(line)))
      return { question: items.join('\n'), options: [] };
  }
  return null;
}

function tutorTransitionQuery(query, messages) {
  const asks = text => /\b(?:what|which)\b[\s\S]*\b(?:module|subject)\b[\s\S]*\b(?:next|after)\b|\b(?:what|which)\b[\s\S]*\bnext\b[\s\S]*\b(?:module|subject)\b|\b(?:what|which)\b[\s\S]*\b(?:comes?\s+after|have\s+after|do\s+after|study\s+after|revise\s+after|(?:we|i)\s+(?:move on to|cover)\s+after)\s+(?:materials|maths|mathematics|statics|analogue)\b|\b(?:after|once)\b[\s\S]*\bmaterials\b[\s\S]*\b(?:what next|what comes next)\b/i.test(text);
  if (asks(query)) return query;
  if (!/^\s*(?:please\s+)?(?:try again|answer (?:that|it) again|what comes next|what.s next)[?!.,\s]*$/i.test(query)) return '';
  for (const message of messages.slice(0, -1).reverse()) {
    if (message.role !== 'user' || message.img) continue;
    if (/^\s*(?:please\s+)?try again[?!.,\s]*$/i.test(message.text)) continue;
    return asks(message.text) ? message.text : '';
  }
  return '';
}

function tutorCourseWords(text) {
  const generic = new Set(['question','course','practice','paper','tutorial','check','exercise','topic','covered','calculate','value','given','state','using','following','explain','show','work','find','answer','what','would','which','from','with','this','that','your','formula','units','part','give','please','label','example']);
  return new Set((String(text || '').toLowerCase().match(/[a-z]{4,}/g) || [])
    .filter(word => !generic.has(word)).map(word => word.replace(/(?:ing|es|s)$/, '')));
}

function tutorCourseOverlap(a, b) {
  return [...a].filter(word => b.has(word)).length;
}

function tutorWantsCourseCheck(text) {
  return !/\b(?:answer|solution|explain|help with|solve for me|graded|timed|live quiz)\b/i.test(text) &&
    /\b(?:give me|ask me|set me|try|want|let.s do|test me|show me)\b.*\b(?:course question|tutorial question|past[- ]paper question|course check|official practice question)\b/i.test(text);
}

function tutorPickCourseCheck(sessions, session, bank, anchor, manual) {
  const topic = tutorCourseWords(anchor || session.topic);
  if (!topic.size) return null;
  const usedHere = new Set(session.msgs.map(m => m.checkpoint?.course && m.checkpoint.bank).filter(Boolean));
  const usedBefore = new Set(Object.values(sessions).filter(s => s.mod === session.mod).flatMap(s =>
    s.msgs.map(m => m.checkpoint?.course && m.checkpoint.bank).filter(Boolean)));
  const earlier = session.msgs.slice(-12).reverse().find(m => m.role === 'assistant' && m.tutorSkill);
  if (!manual && (earlier?.brainGrade !== 'solved' || !tutorCourseOverlap(topic, tutorCourseWords(earlier.tutorSkill)))) return null;
  const recentlyOffered = session.msgs.slice(-8).some(m => m.checkpoint?.course);
  if (!manual && recentlyOffered) return null;
  let best = null, score = -Infinity;
  for (const q of bank) {
    if (usedHere.has(q.id) || !q.q?.trim() || q.q.length > 1500 || !q.answer ||
        !/\b(?:tutorial|worksheets?|past paper|(?:Dec(?:ember)?|May|June) 20\d{2})\b/i.test(q.source) ||
        /\b(?:moodle|graded|formative|assignment|assessment|dummy|mock)\b/i.test(q.source) ||
        (!/\b(?:full|long|challenging|harder)\b/i.test(anchor) && q.marks > 6)) continue;
    if (!q.hasFigure && /\b(?:as shown|the figure|the diagram|below diagram|see figure)\b/i.test(q.q)) continue;
    const content = tutorCourseWords(q.q);
    const unit = tutorCourseWords(q.topic);
    const hits = tutorCourseOverlap(topic, content), unitHits = tutorCourseOverlap(topic, unit);
    if (!hits || hits + unitHits < 2) continue;
    const rating = hits * 4 + unitHits * 2 + (q.work ? 1 : 0) - (usedBefore.has(q.id) || q.seen ? 4 : 0);
    if (rating > score) { best = q; score = rating; }
  }
  return best ? { question: best.q, bank: best.id, options: best.options, course: best.source, skill: best.topic } : null;
}

function tutorCourseResult(pending, grade, assisted) {
  if (!pending?.course || !grade) return null;
  return { id: pending.bank, source: pending.course, skill: pending.skill,
    outcome: grade === 'solved' ? assisted ? 'solved with help' : 'solved independently' : 'needs more practice' };
}

function tutorCourseEvidence(sessions, mod) {
  const rows = Object.values(sessions).filter(s => s.mod === mod).flatMap(s => s.msgs.filter(m => m.courseResult));
  rows.sort((a, b) => (b.questionAt || 0) - (a.questionAt || 0));
  const distinct = new Map();
  for (const m of rows) if (!distinct.has(m.courseResult.id)) distinct.set(m.courseResult.id, m.courseResult);
  const recent = [...distinct.values()].slice(0, 5);
  return recent.length ? '\n[Recent course-practice evidence. Use relevant gaps to choose the next short drill. A supported solve is not independent mastery. Do not repeat the same course problem automatically.]\n' + JSON.stringify(recent) : '';
}

function tutorCourseFeedbackRule(pending) {
  return pending?.course ? '\n[This is a sourced course-practice check. Mark this exact question against its stored answer and the student’s working. Give the score or verdict first. If partial or incorrect, identify the first gap and give one small hint for a retry. Wait for the retry. If correct, briefly give the next relevant practice step.]' : '';
}

function tutorPhotoUnclear(reply, images) {
  return images.length > 0 && /(?:^|\n)[>#*\s]*(?:[⚠️ ]*)?(?:photo\s+)?unclear\b/i.test(reply);
}

function tutorWithoutGrade(reply) {
  return reply.replace(/\[\[study:(?:attempt|solved)\]\]/gi, '');
}

function tutorBacktrack(text) {
  return /\b(?:go|take me|step) back(?: over| to| (?:one|a|1) step)?\b|^\W*(?:please )?(?:continue|start|restart|teach me) (?:teaching me )?from\b/i.test(text);
}

function tutorNotesOnly(text) {
  return /\b(?:taking|writing|copying) (?:my |the )?notes\b|\b(?:notes only|no (?:quiz|quick check|questions))\b/i.test(text);
}

function tutorAck(text) {
  return /^(?:\W*(?:ok(?:ay)?|k|thanks?|thank you|thx|ty|cheers|got it|cool|alright|all right|nice|great|i see|makes sense|understood|noted)\b)+\W*$/i.test(String(text).trim());
}

function parseNum(v) {
  v = String(v || '').replace(/[−–]/g, '-').replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+/g, s => '^' + [...s].map(c => '0123456789-+'['⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺'.indexOf(c)]).join('')).replace(/,/g, '').replace(/\s+/g, '').replace(/^(-?)10\^/, '$11x10^');
  const f = v.match(/^(-?\d*\.?\d+)\/(-?\d*\.?\d+)/);
  if (f) return f[1] / f[2];
  const m = v.match(/^(-?\d*\.?\d+)(?:[eE]([-+]?\d+)|[x×*]10\^?\(?([-+−]?\d+)\)?)?/);
  return m ? parseFloat(m[1]) * Math.pow(10, +(m[2] || m[3] || 0)) : NaN;
}


function tutorQuestion(text) {
  for (const block of [...text.matchAll(/```(question|json)[^\n]*\n([\s\S]*?)```/gi)].reverse()) {
    try {
      const { question, options, bank } = JSON.parse(block[2]);
      if (typeof question === 'string' && question.trim() && (Array.isArray(options) || block[1].toLowerCase() === 'question')) return {
        question: question.trim().slice(0, 1000),
        options: Array.isArray(options) ? options.filter(o => typeof o === 'string').slice(0, 4) : [],
        bank: typeof bank === 'string' ? bank : ''
      };
    } catch {}
  }
  return null;
}

function readNumberedTutorQuestion(m) {
  return m.checkpoint || tutorQuestion(m.text) || tutorVisibleCheck(m.text);
}

// daily: the app's weighted "Today's plan" bar, or '' (the website has no plan fractions).
// Bars only on lesson replies (astra-tutor.md: no bars in casual, rest or admin replies).
function tutorRevisionDisplay(text, session, module, profile, order, index, daily = '') {
  const first = order?.[0], next = order?.[1];
  if (first && next && module === first) {
    text = text.replace(/(^[ \t]*(?:#{1,6}\s+)?\*{0,2}What (?:comes|is) after Materials(?: 1)?\?\*{0,2}[ \t]*\n)([\s\S]*?)(?=^[ \t]*(?:---+$|#{1,6}\s|\*\*[^*\n]+\*\*\s*$|[✍🧠]|(?:\*\*)?Source:)|(?![\s\S]))/gim,
      (_all, title) => title + '\n**' + next + '** is your next full revision module after **' + first + '**.\n\n');
  }
  const lines = /^(?:[ \t]*\*{0,2})(?:Today['’]s [^\n]*?\d+\s*%\s*done|Current topic:[^\n]*?\d+\s*%\s*done)[^\n]*(?:\n[ \t]*[🟩⬜ ]+)?[ \t]*$/gimu;
  const plan = /^[ \t]*\*{0,2}Today['’]s plan [▰▱][^\n]*$/gim;
  const hadBars = /(?:Today['’]s|Current topic:)[^\n]*\d+\s*%\s*done|Today['’]s plan [▰▱]/i.test(text);
  const lesson = hadBars || /worked example|write this down|memorise from it/i.test(text);
  if (!lesson) return text;
  text = text.replace(lines, '').replace(plan, '');
  const bars = daily ? [daily] : [];
  const out = () => bars.length ? bars.join('\n\n') + '\n\n' + text.trimStart() : text;
  if (profile?.module !== module) return out();
  const meter = (done, total) => {
    const pct = Math.round(100 * done / total);
    const green = Math.round(10 * done / total);
    return pct + '% done** ' + '🟩'.repeat(green) + '⬜'.repeat(10 - green);
  };
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());
  if (!daily && profile.date === day && profile.daily?.total > 0) {
    bars.push('**Today’s ' + module.replace(/ 1$/, '') + ' · ' + meter(profile.daily.done, profile.daily.total));
  }
  const topic = profile.topic;
  if (topic?.steps?.length && new RegExp(topic.match, 'i').test(text.slice(0, 3500))) {
    const solved = session.msgs.slice(0, index + 1).filter(m => m.brainGrade === 'solved')
      .map(m => m.tutorSkill || m.courseResult?.skill || '');
    const checked = new Set();
    let done = 0;
    for (const step of topic.steps) {
      if (step.done) { done++; continue; }
      const found = solved.findIndex((skill, i) => !checked.has(i) && new RegExp(step.match, 'is').test(skill));
      if (found >= 0) { checked.add(found); done++; }
    }
    bars.push('**Current topic: ' + topic.label + ' · ' + meter(done, topic.steps.length));
  }
  return out();
}

// Merges newer remote tutor sessions into T (mutated). Keeps local-only fields and local messages before the remote offset.
function tutorMergeSessions(T, remote, digestOf) {
  let changed = false;
  for (const [id, r] of Object.entries(remote || {})) {
    const l = T[id];
    if (l && (r.updated || 0) <= (l.updated || 0)) continue;
    const offset = (r.msgOffset || 0) - (l?.msgOffset || 0);
    const preserve = offset > 0 && l?.msgs.length >= offset;
    const msgs = [...(preserve ? l.msgs.slice(0, offset) : []), ...(r.msgs || []).map((m, i) => {
      const local = l?.msgs[i + offset];
      return local?.text === m.text ? { ...local, ...m } : m;
    })];
    T[id] = { ...l, ...r, msgs, msgOffset: preserve ? l.msgOffset || 0 : r.msgOffset || 0, digest: l?.digest || digestOf(r) };
    changed = true;
  }
  return changed;
}

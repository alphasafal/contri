import { DAY, isHuman, type Reply, type TeamCheck } from './metrics';

/**
 * Detects "I'd like to work on this" style comments so contributors can see when an
 * issue is spoken for — and when a claim has gone quiet. This is a heuristic over
 * public comments; it never replaces asking in the thread.
 */

export type Claim = { login: string; at: string; url: string; text: string };

export type ClaimState = 'none' | 'assigned' | 'claimed' | 'stale';

/** A project-team member who said the work is theirs. `fresh` is false once it is older than the quiet limit. */
export type TeamClaim = { claim: Claim; ageDays: number; fresh: boolean };

export type ClaimStatus = {
  state: ClaimState;
  claim?: Claim;
  assignees: string[];
  ageDays?: number;
  /** Set when a maintainer said they are working on it and the team has not handed it back since. */
  team?: TeamClaim;
  note: string;
};

export const STALE_AFTER_DAYS = 21;

/*
 * A claim needs three things: a first-person intent ("I'd like to", "can I", "I'll"),
 * an action ("work on", "take", "fix") and a target ("this", "it", "the issue", "a PR").
 * The target is what keeps "+1" comments out: "I can confirm the fix works" and
 * "I'm hitting this too, please fix" have an intent word and the word "fix", but nobody
 * is offering to do anything.
 */

const INTENT = [
  // "We" counts for wishes and plans only ("we'd like to take this" from a student team).
  // "Can we fix this?" and "we could fix this by…" ask the project to do it, so the
  // modal forms below stay first person singular.
  String.raw`(?:i|we)(?:'?d| would)(?: really| also| still| definitely)? (?:like|love|be (?:happy|glad|willing|keen|able|interested))`,
  String.raw`(?:i(?:'?m| am)|we(?:'?re| are))(?: really| also| still| definitely)? (?:happy|glad|willing|keen|going|planning|trying|ready|interested|gonna|able)`,
  // "I wish to take this" offers; "I wish I could take this" does not.
  String.raw`(?:i|we) (?:want|wanna|wish to|plan|intend|hope)`,
  // "I'm new here and would like to take this": the wish follows an earlier first-person clause.
  String.raw`(?:i|we)\b[^.?!\n]{0,60}?\band (?:(?:would|'d) (?:like|love)|want|wanna|plan|hope|intend)`,
  String.raw`i(?:'?ll| will| shall| can| could)`,
  String.raw`let me`,
  String.raw`(?:can|could|may|might) i`,
  String.raw`(?:mind|ok|okay|alright|fine|cool) if i`,
  String.raw`(?:happy|glad|willing|would love|love) to`,
].join('|');

/** "I don't think I can fix this", "not sure I can take it" and "I thought I could fix this" are doubts, not offers. */
const DOUBT = String.raw`(?<!\b(?:do(?:n'?t| not) (?:think|believe)|not sure|unsure|doubt|thought|wish(?:ed)?)\s+(?:that\s+|if\s+|whether\s+)?)`;

/**
 * Words allowed between the intent and the action ("I'd like to *try to* fix this").
 * A refusal, or a clause about somebody else ("let me know if *you* fix it",
 * "I'll *wait* for a *maintainer* to grab this"), ends the match.
 */
const GAP = String.raw`(?:(?!'t\b|n't\b|\b(?:not|never|unable|cannot|no longer|you|your|they|them|he|she|someone|somebody|anyone|anybody|nobody|who|whoever|how|if|whether|unless|until|wait|waiting|know|see|ask|wonder|expect|maintainers?|confirm|reproduce)\b)[^.?!\n]){0,40}?`;

const THING = String.raw`(?:issues?|bugs?|problem|task|ticket|feature|fix|part|one|typo|error|crash|docs?|documentation|tests?|work|piece|side|change|request|item)`;
/**
 * What is being taken: "this", "it", "the backend fix", "#123". "Take this opportunity",
 * "take that into account", "contribute to this project" and "fix this in my app" (a
 * workaround) are not about the issue. "Take this as my first issue" is.
 */
const NOT_THE_ISSUE = String.raw`(?! (?:opportunity|chance|way|approach|workaround|offline|into|as\b(?! (?:my|a|an) (?:very )?(?:first|starter|beginner))|seriously|personally|locally|project|repo|repository|library|package|codebase|community|organi[sz]ation|discussion|conversation|thread|(?:in|on|for) (?:my|our) (?:own |local )?(?:app|project|code|codebase|repo|fork|setup|case|end|side|machine|env|environment|build))\b)`;
const TARGET = String.raw`(?:(?:this|it|that|these|those)\b${NOT_THE_ISSUE}|(?:the|a|an) (?:[\w-]+ ){0,2}${THING}\b|#\d+)`;

const VERB = String.raw`(?:work(?:ing)? on|contribut(?:e|ing) to|tak(?:e|ing)(?: up| on| over| care of)?|pick(?:ing)?(?: up)?|grab(?:bing)?|claim(?:ing)?|handl(?:e|ing)|tackl(?:e|ing)|fix(?:ing)?|solv(?:e|ing)|resolv(?:e|ing)|address(?:ing)?|implement(?:ing)?|look(?:ing)? into|investigat(?:e|ing)|debug(?:ging)?|patch(?:ing)?|(?:get(?:ting)? )?start(?:ed|ing)? on)`;
const PR_NOUN = String.raw`(?:a|an|the|my) (?:[\w-]+ ){0,2}(?:prs?|pull requests?|merge requests?|patch|fix)\b`;
const SEND_PR = String.raw`(?:open(?:ing)?|submit(?:ting)?|send(?:ing)?|rais(?:e|ing)|creat(?:e|ing)|mak(?:e|ing)|put(?:ting)? up|fil(?:e|ing)|push(?:ing)?|prepar(?:e|ing)|draft(?:ing)?|writ(?:e|ing)|post(?:ing)?|contribut(?:e|ing)|provid(?:e|ing)) (?:up )?${PR_NOUN}`;

const ACTION = [
  `${VERB} ${TARGET}`,
  String.raw`pick(?:ing)? (?:this|it|that)(?: one)? up\b`,
  SEND_PR,
  String.raw`giv(?:e|ing) (?:this|it|that)(?: one)? a (?:try|shot|go|stab|crack|whirl)\b`,
  String.raw`(?:tak(?:e|ing)|hav(?:e|ing)) a (?:stab|shot|crack|swing|go|whack) at\b`,
  String.raw`(?:be|get) assigned\b`,
  String.raw`get (?:this|it|that)(?: issue| one)? assigned\b`,
  // "Let me try this one", "can I try this?". A bare "I'll try this" is someone testing a suggestion.
  String.raw`(?:try|attempt)(?:ing)? (?:(?:this|that) (?:one|issue|task|bug)\b|(?:this|it)(?: one| out)?\s*\?)`,
  String.raw`do(?:ing)? (?:this|that) (?:one|issue|task)\b`,
  // Help counts when it names the work: "help fix this", "help with this issue". "I can help with this" may be an offer of logs.
  String.raw`help(?:ing)? (?:out )?(?:(?:to )?(?:fix|solve|resolve|implement|tackle) ${TARGET}|(?:with|on) (?:this|that|the) (?:issue|bug|task|ticket|one)\b)`,
  String.raw`add(?:ing)? (?:support for (?:this|it|that)\b|(?:this|that|the) (?:[\w-]+ ){0,2}(?:feature|functionality|option|flag|command|endpoint|check|validation)\b)`,
  String.raw`(?:(?:updat|improv|writ)(?:e|ing)|add(?:ing)?) (?:the |some |a )?(?:[\w-]+ )?(?:docs?|documentation|readme|tests?) for (?:this|it|that)\b`,
  String.raw`(?:updat|improv)(?:e|ing) the (?:docs?|documentation|readme)\b`,
].join('|');

const WORKING_ON = String.raw`working on (?:this|it|that|a fix|the fix|a patch|a pr|the pr)\b`;
/** "I'm taking this", "I am fixing it". Without "I'm", "Fixing this would break the API" is an opinion. */
const DOING = String.raw`\b(?:i'?m|i am)\s+(?:already |currently |now |still |just )?(?:(?:taking|picking up|grabbing|claiming|fixing|tackling|handling|implementing|addressing|solving) ${TARGET}|picking (?:this|it|that)(?: one)? up\b)`;
/** Things only someone already doing the work says: "I've started on this", "I opened a PR", "I have a fix". */
const UNDERWAY = [
  String.raw`\bi(?:'?m| am) on (?:it|this)\b`,
  String.raw`\bi(?:'ve| have)?(?: already| just)? (?:started|begun) (?:work(?:ing)? on|on|fixing|implementing|looking into) ${TARGET}`,
  String.raw`\bi(?:'ve| have)?(?: already| just)? (?:opened|submitted|created|pushed|sent|raised|made|put up|written|drafted|filed) ${PR_NOUN}`,
  String.raw`\bi(?:'ve| have|'ve got| have got| got) (?:a|an|my) (?:[\w-]+ ){0,2}(?:prs?|pull requests?|patch|fix|branch)\b`,
  String.raw`^\s*(?:just |already )?started (?:work(?:ing)? on|on) ${TARGET}`,
];

const CLAIM_PATTERNS = [
  new RegExp(String.raw`${DOUBT}\b(?:${INTENT})\b${GAP}\b(?:${ACTION})`, 'i'),
  // Require a request or a current status, not a question about a past assignment.
  /(?:^|[.!,:]\s*|@[\w-]+\s+)\s*(?:(?:can|could|would) (?:you|someone|anyone|a maintainer) )?(?:(?:please|kindly|pls|plz) )?assign (?:this |it )?(?:issue |one )?(?:to )?me\b/im,
  /^\s*(?:(?:this(?: issue)?|it) is (?:now )?)?assigned to me(?:[.!]|$)/im,
  // Bot commands: "/assign" (Prow), ".take" and a bare "take" (pandas, scikit-learn), "!claim".
  // "/assign @someone" hands the issue to someone else; isClaimText() removes a self-mention first.
  /^\s*\/(?:assign|take|claim)\b(?!\s+@)/im,
  /^\s*(?:[.!](?:take|claim|assign)|take|claim|assign me)\s*[.!]?\s*$/im,
  new RegExp(DOING, 'i'),
  /^\s*(?:taking|claiming|grabbing|picking up) (?:this|it|that)(?: one| issue)?(?: up)?\s*(?:[.!,:;)]|$)/im,
  /^\s*i(?:'ve)? got (?:this|it)(?: one)?\s*[.!]*\s*$/im,
  // First person only: "@bob is already working on this" is news about Bob, not a claim.
  new RegExp(String.raw`(?:^|\b(?:i'?m|i am)\s+(?:already |currently |now |still )?)${WORKING_ON}`, 'im'),
  /^\s*on it\b/im,
  /(?:^\s*|\bi call(?:ing)? )dibs\b/im,
  ...UNDERWAY.map((p) => new RegExp(p, 'im')),
];

/**
 * The same offers in other languages. English is matched by structure (intent, action, target);
 * these are whole phrases only, kept to wording that means "I will do this" and nothing else, so a
 * language CONTRI does not know stays "no claim" instead of a guess. `\b` only works next to
 * ASCII letters, so the Chinese, Japanese and Russian patterns do without it.
 */
const OTHER_LANGUAGES = [
  // Spanish: "me gustaría trabajar en esto", "¿puedo tomar este issue?", "yo me encargo"
  /\b(?:me gustar[ií]a|quisiera|quiero|puedo|podr[ií]a) (?:trabajar en|tomar|encargarme de|resolver|arreglar|solucionar|hacer) (?:esto|est[ea]|el|la)\b/i,
  /\b(?:yo )?me encargo\b|\bas[ií]gn[ae](?:n)?me(?:lo|la)?\b/i,
  // Portuguese: "gostaria de trabalhar nisso", "posso pegar essa issue?", "vou resolver isso"
  /\b(?:gostaria de|quero|posso|poderia|vou) (?:trabalhar (?:nisso|nisto|ness[ea]|nest[ea])|pegar (?:isso|ess[ea]|est[ea])|resolver (?:isso|ess[ea]|est[ea])|corrigir (?:isso|ess[ea]|est[ea]))/i,
  /\bpode(?:m)? (?:me )?atribuir (?:isso |essa issue |esta issue )?(?:a|para) mim\b/i,
  // French: "j'aimerais travailler dessus", "je m'en occupe", "je peux m'en charger"
  /\bj(?:e voudrais|'aimerais|e souhaite|e peux|e vais) (?:bien )?(?:travailler (?:dessus|sur (?:ce|cette|ça|cela))|m'en (?:occuper|charger)|(?:le |la )?(?:prendre|corriger|r[ée]soudre))\b/i,
  /\bje m'en (?:occupe|charge)\b/i,
  // German: "ich würde das gerne übernehmen", "kann ich das übernehmen?", "ich kümmere mich darum"
  /\b(?:ich (?:w[üu]rde|m[öo]chte|kann|werde|will)|kann ich|darf ich)\b[^.?!\n]{0,30}?(?:[üu]bernehmen|daran arbeiten|beheben|fixen)\b/i,
  /\bich k[üu]mmere mich (?:darum|drum)\b/i,
  // Chinese: "我来修复这个", "我想认领这个 issue", "可以分配给我吗", "请把这个 issue 分配给我"
  /我(?:想要?|可以|能不能|能|来|会|愿意|要)(?:试着|尝试)?(?:认领|接手|负责|处理|解决|修复|修|做)(?:一下)?(?:这个|这|此|该|它|吧|$)/m,
  /(?:分配|指派|assign)\s*给我/i,
  // Japanese: "私がやります", "担当します", "対応させてください"
  /(?:私が|僕が|自分が)?(?:担当|対応|修正)(?:します|させてください|したいです)|(?:私が|僕が)やります/,
  // Russian: "я займусь этим", "можно я возьму?", "возьму в работу"
  /(?:^|[^а-яё])(?:я (?:займусь|возьмусь|возьму|исправлю|сделаю)|можно(?:,)? я (?:возьму|займусь|сделаю)|возьму (?:в работу|на себя|это)|беру (?:в работу|на себя|это))/i,
];

/**
 * A maintainer who writes "I can take a look" or "can I help?" is triaging, not taking the
 * issue. Only statements that the work is theirs or under way count for the project team:
 * "I'll fix this", "I'm working on it", "I have a PR for this".
 */
const TEAM_PATTERNS = [
  new RegExp(
    String.raw`${DOUBT}\bi(?:'?ll| will|'?m going to| am going to|'?m gonna)\b${GAP}\b(?:(?:fix|handle|tackle|take care of|take|pick up|implement|address|patch|work on|sort) ${TARGET}|${SEND_PR})`,
    'i',
  ),
  new RegExp(String.raw`(?:^|\b(?:i'?m|i am)\s+(?:already |currently |now |still )?)${WORKING_ON}`, 'im'),
  new RegExp(DOING, 'i'),
  /^\s*on it\b/im,
  ...UNDERWAY.map((p) => new RegExp(p, 'im')),
];

/** The team handing an issue to the community cancels an earlier "I'll fix this" from the team. */
const TEAM_OPEN_PATTERNS = [
  /\b(?:prs?|pull requests?|contributions?|patches|a pr|a pull request|a patch) (?:(?:are|is|would be|very|most|always|more than) )*welcomed?\b/i,
  /\bup for grabs\b/i,
  /\bhelp (?:is )?wanted\b/i,
  /\bfeel free to\b/i,
  /\bhappy to (?:review|accept|merge|take a (?:pr|pull request|patch))\b/i,
  /\banyone (?:can|is welcome to|who wants to|interested)\b/i,
];

const RELEASE_PATTERNS = [
  /\b(?:no longer|not) (?:working|able to work) on\b/i,
  /\bunassign me\b/i,
  /\bfeel free to (?:take|pick|grab)\b/i,
  // "can't finish it" gives the issue back; "can't finish this week" or "today" is a delay.
  /\b(?:won'?t|can'?t|cannot|unable to|not going to) (?:be able to )?(?:(?:work on|finish|fix|take) (?:this|it)\b(?! ?(?:week|month|year|today|tonight|tomorrow|weekend|sprint|morning|afternoon|evening|until|before|by |right now|now\b))|continue(?: (?:with )?(?:this|it))?(?=[\s,.!]*$|[.,!]))/im,
  /\b(?:don'?t|do not|won'?t|will not|no longer) have (?:the |enough )?(?:time|bandwidth|capacity)\b/i,
  /\bsomeone else (?:can|could|should|may|is welcome to) (?:take|pick|grab|have|work on)\b/i,
  /\b(?:i'?m|i am) (?:dropping|abandoning|giving up on|stepping (?:away|back) from) (?:this|it)\b/i,
];

/**
 * "Is anyone working on this?" is a question, not a claim, but what follows it often
 * is ("if not, I'd like to take it"). The question is dropped and the rest is judged.
 */
const QUESTION_ABOUT_OTHERS =
  /^[^.?!\n]*\b(?:is |has )?(?:anyone|someone|somebody|anybody)\b[^.?!\n]*\bworking on\b[^.?!\n]*[?.!]?/gim;

/**
 * "I can fix this by downgrading to v2" and "I was able to solve it using the old flag" report
 * a workaround; nobody is offering a patch. "I'll fix this by Friday" is still a claim.
 */
const WORKAROUND =
  /\bi (?:can|could|was able to|am able to|'?m able to|managed to)\b[^.?!\n]{0,30}?\b(?:fix|solve|resolve|avoid|work around|get around) (?:this|it|that)(?: issue| problem| error| bug)? (?:by \w+ing|using)\b[^.?!\n]*/gi;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `author` is the commenter's login, when known: "/assign @me-myself" is then read as
 * "/assign", while "/assign @someone-else" stays what it is, giving the issue to another person.
 */
export function isClaimText(text: string, author?: string): boolean {
  let body = stripQuotes(text).replace(QUESTION_ABOUT_OTHERS, ' ').replace(WORKAROUND, ' ');
  if (author)
    body = body.replace(
      new RegExp(String.raw`^(\s*\/(?:assign|take|claim))\s+@${escapeRegExp(author)}(?![\w-])`, 'gim'),
      '$1',
    );
  return CLAIM_PATTERNS.some((p) => p.test(body)) || OTHER_LANGUAGES.some((p) => p.test(body));
}

export const isReleaseText = (text: string) => RELEASE_PATTERNS.some((p) => p.test(stripQuotes(text)));

/** A project-team statement that the work is theirs or already under way. */
export const isTeamClaimText = (text: string) => {
  const body = stripQuotes(text).replace(QUESTION_ABOUT_OTHERS, ' ');
  return TEAM_PATTERNS.some((p) => p.test(body));
};

/** The project team inviting others to take the issue ("PRs welcome", "feel free to pick this up"). */
export const isTeamOpenText = (text: string) => {
  const body = stripQuotes(text);
  return TEAM_OPEN_PATTERNS.some((p) => p.test(body)) || RELEASE_PATTERNS.some((p) => p.test(body));
};

/**
 * Ignores quoted replies (`> ...`), code blocks and text GitHub does not show \u2014
 * HTML comments and collapsed `<details>` \u2014 so we judge only what the person
 * visibly wrote and a hidden "I'll take this" cannot fake a claim.
 * Curly apostrophes (smart quotes on phones and macOS) are treated as straight ones.
 */
function stripQuotes(text: string) {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<details\b[\s\S]*?(?:<\/details\s*>|$)/gi, ' ')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('>'))
    .join('\n');
}

/** The issue as it was opened, so an offer its author made in the body is seen. */
export type Opening = { login: string | null; association: string; body: string; at: string; url: string };

/*
 * Many issue forms ask "Are you willing to submit a PR?". An author who ticks that box, answers
 * yes, or writes "I can open a pull request for this" has claimed the issue before the first
 * comment exists, and projects usually wait for them. A body is long and full of "I tried to fix
 * this by…", so it is not read like a comment: only a ticked box, an answered form question and a
 * plain offer of a pull request count.
 */
const OFFERED_WORK = String.raw`(?:(?:submit|open|send|create|raise|make|provide|contribut|implement|writ)\w*\s+(?:a |an |the )?(?:pr|pull request|merge request|patch|fix)\b|(?:work(?:ing)? on|implement(?:ing)?|fix(?:ing)?|tackl(?:e|ing))\s+(?:this|it|the (?:issue|fix|feature|bug))\b|contribut(?:e|ing) (?:to )?(?:this|a fix|the fix|a patch|an implementation)\b)`;
const OFFER_IN_BOX = new RegExp(OFFERED_WORK, 'i');
const OFFER_QUESTION = new RegExp(
  String.raw`${OFFERED_WORK}|\bwilling(?:ness)? to (?:contribute|help|submit|work)\b`,
  'i',
);
const SAYS_YES = /^(?:[-*]\s*\[x\]\s*)?(?:yes|yep|yeah|sure|of course|i (?:am|will|can|would)|i'(?:m|d|ll))\b/i;
const SAYS_NO = /\b(?:no|not|cannot|unable|can'?t|won'?t|don'?t|isn'?t)\b/i;
const UNSURE = String.raw`(?<!\b(?:not sure|unsure|do(?:n'?t| not) (?:think|know)|doubt)\s+(?:that\s+|if\s+|whether\s+)?)`;
const OFFER_SENTENCES = [
  new RegExp(
    String.raw`${UNSURE}\bi(?:'?m| am| would be|'?d be|'?ll be) (?:happy|willing|glad|keen|open) to (?:submit|open|send|create|raise|make|provide|contribute|write|implement|work on)\b[^.?!\n]{0,40}?\b(?:pr|pull request|patch|fix)\b`,
    'i',
  ),
  new RegExp(
    String.raw`${UNSURE}\b(?:i (?:can|could|will|would like to|plan to|want to|intend to)|i'(?:ll|d like to|d love to)) (?:submit|open|send|create|raise|make|provide|contribute|write) (?:a |an |the )?(?:pr|pull request|patch)\b`,
    'i',
  ),
];

/** The words in an issue body where its author offers to do the work, or null. */
export function authorOffer(body: string): string | null {
  const text = stripQuotes(body);
  const lines = text.split('\n').map((line) => line.trim());
  for (let i = 0; i < lines.length; i++) {
    const box = /^[-*]\s*\[x\]\s*(.+)$/i.exec(lines[i]);
    if (box && OFFER_IN_BOX.test(box[1]) && !SAYS_NO.test(box[1])) return box[1];
    // "### Are you willing to submit a PR?", answered on the next line that has text.
    const heading = /^#{1,6}\s+(.+)$/.exec(lines[i]);
    if (heading && OFFER_QUESTION.test(heading[1])) {
      const answer = lines.slice(i + 1).find(Boolean) ?? '';
      if (SAYS_YES.test(answer) && !SAYS_NO.test(answer))
        return `${heading[1]} ${answer.replace(/^[-*]\s*\[x\]\s*/i, '')}`;
    }
  }
  // Checkboxes were judged above: an unticked "[ ] I'm willing to submit a PR" is a no, not a sentence.
  const prose = lines.filter((line) => !/^[-*]\s*\[[ x]?\]/i.test(line));
  for (const pattern of OFFER_SENTENCES) {
    const line = prose.find((candidate) => pattern.test(candidate));
    if (line) return line;
  }
  return null;
}

export function detectClaims(comments: Reply[], isTeam: TeamCheck, opening?: Opening): Claim[] {
  const released = new Map<string, number>();
  const claims: Claim[] = [];
  if (
    opening?.login &&
    isHuman({ login: opening.login, bot: /\[bot\]$/i.test(opening.login) }) &&
    !isTeam(opening.login, opening.association)
  ) {
    const offer = authorOffer(opening.body);
    if (offer) claims.push({ login: opening.login, at: opening.at, url: opening.url, text: summarize(offer) });
  }
  const ordered = [...comments].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const c of ordered) {
    if (!isHuman(c.author) || !c.body || isTeam(c.author.login, c.association)) continue;
    const login = c.author.login;
    if (isClaimText(c.body, login)) {
      claims.push({ login, at: c.at, url: c.url, text: summarize(c.body) });
    } else if (isReleaseText(c.body)) {
      released.set(login.toLowerCase(), Date.parse(c.at));
    }
  }
  return claims.filter((claim) => {
    const releasedAt = released.get(claim.login.toLowerCase());
    return releasedAt === undefined || releasedAt < Date.parse(claim.at);
  });
}

/**
 * The latest "I'll fix this" / "I'm working on it" from the project team, unless someone on
 * the team later opened the issue to contributors ("PRs welcome"). Outside contributors'
 * offers are handled by `detectClaims`.
 */
export function detectTeamClaim(comments: Reply[], isTeam: TeamCheck, now = Date.now()): TeamClaim | undefined {
  let found: Claim | undefined;
  const ordered = [...comments].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const c of ordered) {
    if (!isHuman(c.author) || !c.body || !isTeam(c.author.login, c.association)) continue;
    if (isTeamClaimText(c.body)) found = { login: c.author.login, at: c.at, url: c.url, text: summarize(c.body) };
    else if (isTeamOpenText(c.body)) found = undefined;
  }
  if (!found) return undefined;
  const claimant = found.login.toLowerCase();
  const lastActivity = Math.max(
    Date.parse(found.at),
    ...comments
      .filter((c) => c.author?.login.toLowerCase() === claimant)
      .map((c) => Date.parse(c.at))
      .filter(Number.isFinite),
  );
  const ageDays = Math.max(0, Math.floor((now - lastActivity) / DAY));
  return { claim: found, ageDays, fresh: ageDays <= STALE_AFTER_DAYS };
}

const ago = (days: number) => (days === 0 ? 'today' : `${days} day${days === 1 ? '' : 's'} ago`);

function summarize(body: string) {
  const line = stripQuotes(body).replace(/\s+/g, ' ').trim();
  return line.length > 140 ? `${line.slice(0, 137)}…` : line;
}

export function claimStatus(input: {
  comments: Reply[];
  isTeam: TeamCheck;
  assignees: string[];
  /** Authors of open pull requests that reference the issue. */
  openPrAuthors: string[];
  /** The issue body and its author. Without it only comments are read. */
  opening?: Opening;
  now?: number;
}): ClaimStatus {
  const now = input.now ?? Date.now();
  const { assignees } = input;
  if (assignees.length)
    return {
      state: 'assigned',
      assignees,
      note: `Assigned to ${assignees.map((a) => `@${a}`).join(', ')}. Ask in the thread before starting.`,
    };
  const claims = detectClaims(input.comments, input.isTeam, input.opening);
  // An older offer with recent follow-up or an open PR still matters when a newer offer goes quiet.
  const prAuthors = new Set(input.openPrAuthors.map((a) => a.toLowerCase()));
  const activity = new Map<string, number>();
  for (const c of input.comments) {
    if (!isHuman(c.author)) continue;
    const login = c.author.login.toLowerCase();
    const at = Date.parse(c.at);
    if (Number.isFinite(at)) activity.set(login, Math.max(activity.get(login) ?? at, at));
  }
  let claim: Claim | undefined;
  let lastActivity = -Infinity;
  let hasPr = false;
  for (const offer of claims) {
    const login = offer.login.toLowerCase();
    const at = activity.get(login) ?? Date.parse(offer.at);
    const linked = prAuthors.has(login);
    if (!claim || (linked !== hasPr ? linked : at >= lastActivity)) {
      claim = offer;
      lastActivity = at;
      hasPr = linked;
    }
  }
  const team = detectTeamClaim(input.comments, input.isTeam, now);
  const teamNote = team
    ? ` @${team.claim.login} from the project team said they are working on it ${ago(team.ageDays)}.`
    : '';
  if (!claim)
    return {
      state: 'none',
      assignees,
      ...(team ? { team } : {}),
      note: team ? `No claim from outside contributors.${teamNote}` : 'No public claim found in the comments.',
    };
  const ageDays = Math.max(0, Math.floor((now - lastActivity) / DAY));
  const offered = ago(Math.max(0, Math.floor((now - Date.parse(claim.at)) / DAY)));
  const shared = { claim, assignees, ageDays, ...(team ? { team } : {}) };
  if (hasPr) return { state: 'claimed', ...shared, note: `@${claim.login} has an open pull request for this.` };
  if (ageDays > STALE_AFTER_DAYS)
    return {
      state: 'stale',
      ...shared,
      note: `@${claim.login} offered to work on this ${offered} with no linked pull request since. It may be free — ask politely in the thread first.${teamNote}`,
    };
  return {
    state: 'claimed',
    ...shared,
    note: `@${claim.login} offered to work on this ${offered}.`,
  };
}

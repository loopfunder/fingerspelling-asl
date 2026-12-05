// Exact local mirror of LoopFunder's multi-view jury vote aggregator
// (matches loopfunder api/_lib/desk-gpu.js aggregateJuryVotes).
const VOTE_KEYS = new Set(['judge_id', 'score', 'nsfw_flag', 'watermark_flag', 'reason']);
const JUDGE_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/i;
const ADVISORY_JUDGE_SET = new Set(['vlm-aesthetic', 'vision-advisory', 'aesthetic-judge']);
const ADVISORY_MAX_SWING = 0.05;

function medianOf(sorted) {
  const n = sorted.length;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function aggregateJuryVotes(votes, { quorum = 1, minScore = 0.7 } = {}) {
  if (!Array.isArray(votes) || votes.length === 0 || votes.length > 9) {
    throw new Error('jury_votes must contain 1 to 9 structured vote objects.');
  }
  const seenJudges = new Set();
  const parsed = [];

  for (const v of votes) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
      throw new Error('Each jury vote must be a JSON object.');
    }
    for (const k of Object.keys(v)) {
      if (!VOTE_KEYS.has(k)) throw new Error(`Unknown jury vote field '${k}'.`);
    }
    if (typeof v.judge_id !== 'string' || !JUDGE_ID_RE.test(v.judge_id)) {
      throw new Error('Invalid jury judge_id.');
    }
    const normJudge = v.judge_id.toLowerCase();
    if (seenJudges.has(normJudge)) {
      throw new Error('Duplicate judge_id in jury_votes.');
    }
    seenJudges.add(normJudge);

    if (typeof v.score !== 'number' || !Number.isFinite(v.score) || v.score < 0 || v.score > 1) {
      throw new Error('Jury vote score must be a finite number in [0, 1].');
    }
    if (v.nsfw_flag !== undefined && typeof v.nsfw_flag !== 'boolean') {
      throw new Error('nsfw_flag must be boolean.');
    }
    if (v.watermark_flag !== undefined && typeof v.watermark_flag !== 'boolean') {
      throw new Error('watermark_flag must be boolean.');
    }
    parsed.push({
      advisory: ADVISORY_JUDGE_SET.has(normJudge),
      score: v.score,
      nsfw: v.nsfw_flag === true,
      watermark: v.watermark_flag === true,
      reason: typeof v.reason === 'string' ? v.reason.slice(0, 160) : '',
    });
  }

  if (parsed.some((v) => v.nsfw)) {
    return { accepted: false, medianScore: 0, voteCount: parsed.length, reason: 'Visual jury flagged unsafe content.' };
  }
  if (parsed.some((v) => v.watermark)) {
    return { accepted: false, medianScore: 0, voteCount: parsed.length, reason: 'Visual jury flagged watermark or injected overlay.' };
  }
  if (parsed.length < quorum) {
    return {
      accepted: false,
      medianScore: 0,
      voteCount: parsed.length,
      reason: `Visual jury quorum not met (${parsed.length} of ${quorum} votes).`,
    };
  }

  const core = parsed.filter((v) => !v.advisory);
  const advisory = parsed.filter((v) => v.advisory);
  if (core.length === 0) {
    return {
      accepted: false,
      medianScore: 0,
      voteCount: parsed.length,
      reason: 'Visual jury needs at least one deterministic judge; an advisory vote cannot decide alone.',
    };
  }

  const coreMedian = medianOf(core.map((v) => v.score).sort((a, b) => a - b));
  const coreAccepted = coreMedian >= minScore;
  let exactMedian = coreMedian;
  if (advisory.length > 0) {
    const advisoryMean = advisory.reduce((sum, v) => sum + v.score, 0) / advisory.length;
    const upward = coreAccepted ? ADVISORY_MAX_SWING : 0;
    const swing = Math.max(-ADVISORY_MAX_SWING, Math.min(upward, advisoryMean - coreMedian));
    exactMedian = Math.max(0, Math.min(1, coreMedian + swing));
  }
  const accepted = coreAccepted && exactMedian >= minScore;
  const floored = Math.floor(exactMedian * 1000 + 1e-12) / 1000;
  const failingPool = coreAccepted ? advisory : core;
  const failingReason = failingPool.find((v) => v.score < minScore && v.reason)?.reason;
  return {
    accepted,
    medianScore: floored,
    voteCount: parsed.length,
    reason: accepted ? null : (failingReason || `Visual jury median ${floored.toFixed(3)} < required ${Number(minScore).toFixed(3)}.`),
  };
}

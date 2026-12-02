import type { DB } from "../db/db.js";
import { all, get, run } from "../db/db.js";
import { uid, nowIso } from "../lib/ids.js";
import { CHALLENGES, COURSES, findCourse, findLesson, findQuiz } from "./content.js";
import { bad, notFound } from "../lib/errors.js";
import type { PortfolioService } from "../engine/portfolio.js";

const ETFS = ["SPY", "QQQ", "IWM", "VEA"];

export class LearnService {
  constructor(private db: DB, private portfolio: PortfolioService) {}

  /** Course catalog without quiz answers. */
  catalog(userId: string) {
    const done = new Set(all(this.db, "SELECT lesson_id FROM lesson_progress WHERE user_id = ?", userId).map((r) => r.lesson_id));
    const passed = new Set(all(this.db, "SELECT quiz_id FROM quiz_attempts WHERE user_id = ? AND passed = 1", userId).map((r) => r.quiz_id));
    const certs = new Set(all(this.db, "SELECT course_id FROM certificates WHERE user_id = ?", userId).map((r) => r.course_id));
    return COURSES.map((c) => ({
      id: c.id, level: c.level, title: c.title, summary: c.summary, tags: c.tags, challengeIds: c.challengeIds ?? [],
      lessons: c.lessons.map((l) => ({ id: l.id, title: l.title, minutes: l.minutes, completed: done.has(l.id), exercise: l.exercise })),
      quiz: { id: c.quiz.id, questions: c.quiz.questions.length, passPct: c.quiz.passPct, passed: passed.has(c.quiz.id) },
      progressPct: Math.round(((c.lessons.filter((l) => done.has(l.id)).length + (passed.has(c.quiz.id) ? 1 : 0)) / (c.lessons.length + 1)) * 100),
      certified: certs.has(c.id),
    }));
  }

  lesson(userId: string, id: string) {
    const f = findLesson(id); if (!f) throw notFound("Lesson not found");
    const idx = f.course.lessons.findIndex((l) => l.id === id);
    const completed = !!get(this.db, "SELECT 1 FROM lesson_progress WHERE user_id = ? AND lesson_id = ?", userId, id);
    return { ...f.lesson, courseId: f.course.id, courseTitle: f.course.title, completed, prev: f.course.lessons[idx - 1]?.id ?? null, next: f.course.lessons[idx + 1]?.id ?? null };
  }

  completeLesson(userId: string, id: string) {
    const f = findLesson(id); if (!f) throw notFound("Lesson not found");
    run(this.db, "INSERT OR IGNORE INTO lesson_progress(user_id, lesson_id, completed_at) VALUES (?,?,?)", userId, id, nowIso());
    this.maybeCertify(userId, f.course.id);
    return { ok: true };
  }

  quiz(id: string) {
    const c = findQuiz(id); if (!c) throw notFound("Quiz not found");
    return { id, courseId: c.id, title: `${c.title} — Quiz`, passPct: c.quiz.passPct, questions: c.quiz.questions.map((q, i) => ({ index: i, q: q.q, options: q.options })) };
  }

  /** Graded server-side; answers are never sent to the client before submission. */
  submitQuiz(userId: string, id: string, answers: number[]) {
    const c = findQuiz(id); if (!c) throw notFound("Quiz not found");
    if (!Array.isArray(answers) || answers.length !== c.quiz.questions.length) throw bad("invalid_answers", `Expected ${c.quiz.questions.length} answers`);
    const results = c.quiz.questions.map((q, i) => ({ index: i, correct: answers[i] === q.answer, answer: q.answer, chosen: answers[i], explain: q.explain }));
    const score = (results.filter((r) => r.correct).length / results.length) * 100;
    const passed = score >= c.quiz.passPct;
    run(this.db, "INSERT INTO quiz_attempts(id,user_id,quiz_id,score,passed,answers,created_at) VALUES (?,?,?,?,?,?,?)", uid(), userId, id, score, passed ? 1 : 0, JSON.stringify(answers), nowIso());
    const certificate = passed ? this.maybeCertify(userId, c.id) : null;
    return { score: Math.round(score), passed, results, certificate };
  }

  private maybeCertify(userId: string, courseId: string) {
    const c = findCourse(courseId)!;
    const done = all(this.db, "SELECT lesson_id FROM lesson_progress WHERE user_id = ?", userId).map((r) => r.lesson_id);
    const passed = get(this.db, "SELECT 1 FROM quiz_attempts WHERE user_id = ? AND quiz_id = ? AND passed = 1", userId, c.quiz.id);
    if (!passed || !c.lessons.every((l) => done.includes(l.id))) return null;
    run(this.db, "INSERT OR IGNORE INTO certificates(id,user_id,course_id,issued_at) VALUES (?,?,?,?)", uid(), userId, courseId, nowIso());
    return get(this.db, "SELECT * FROM certificates WHERE user_id = ? AND course_id = ?", userId, courseId);
  }

  certificates(userId: string) {
    return all(this.db, "SELECT c.*, u.display_name FROM certificates c JOIN users u ON u.id = c.user_id WHERE user_id = ? ORDER BY issued_at DESC", userId).map((c) => ({ ...c, courseTitle: findCourse(c.course_id)?.title, level: findCourse(c.course_id)?.level }));
  }

  /** Evaluate simulated trading challenges against the learner's real simulated account. */
  async challenges(userId: string, accountId: string) {
    const s = await this.portfolio.summary(accountId);
    const eq = Number(s.totals.equity);
    const fills = all(this.db, "SELECT f.*, o.type FROM fills f JOIN orders o ON o.id = f.order_id WHERE f.account_id = ?", accountId);
    const openStops = all(this.db, "SELECT * FROM orders WHERE account_id = ? AND side = 'sell' AND type IN ('stop','stop_limit','trailing_stop') AND status IN ('open','partially_filled')", accountId);
    const sectors = new Set(s.positions.map((p) => p.sector));
    const maxW = Math.max(0, ...s.positions.map((p: any) => Number(p.weight)));
    const checks: Record<string, () => { ok: boolean; detail: string }> = {
      anyFill: () => ({ ok: fills.some((f) => f.side === "buy"), detail: `${fills.length} fills recorded` }),
      limitFill: () => ({ ok: fills.some((f) => f.type === "limit"), detail: `${fills.filter((f) => f.type === "limit").length} limit fills` }),
      etfCore: () => { const w = s.positions.filter((p) => ETFS.includes(p.symbol)).reduce((a, p) => a + Number(p.marketValue), 0) / (eq || 1) * 100; return { ok: w >= 20, detail: `Broad ETFs = ${w.toFixed(1)}% of equity` }; },
      diversified: () => ({ ok: s.positions.length >= 5 && sectors.size >= 3 && maxW <= 30, detail: `${s.positions.length} positions, ${sectors.size} sectors, max weight ${maxW.toFixed(1)}%` }),
      protectiveStop: () => ({ ok: openStops.some((o) => s.positions.some((p) => p.symbol === o.symbol)), detail: `${openStops.length} open protective orders` }),
      maxWeight: () => { const inv = 100 - Number(s.risk.cashPct); return { ok: inv >= 70 && maxW <= 15, detail: `Invested ${inv.toFixed(1)}%, max weight ${maxW.toFixed(1)}%` }; },
    };
    const completed = new Map(all(this.db, "SELECT * FROM challenge_completions WHERE user_id = ?", userId).map((r) => [r.challenge_id, r]));
    return CHALLENGES.map((ch) => {
      const r = checks[ch.check]();
      if (r.ok && !completed.has(ch.id)) { run(this.db, "INSERT OR IGNORE INTO challenge_completions(user_id,challenge_id,completed_at,evidence) VALUES (?,?,?,?)", userId, ch.id, nowIso(), r.detail); completed.set(ch.id, { completed_at: nowIso() }); }
      return { ...ch, currentlyMet: r.ok, detail: r.detail, completedAt: completed.get(ch.id)?.completed_at ?? null };
    });
  }

  /** Personalised recommendations: behaviour-driven first, then the next unfinished course at the learner's level. */
  recommendations(userId: string, observations: { pattern: string; summary: string }[], lessonByPattern: Record<string, string | undefined>) {
    const cat = this.catalog(userId);
    const recs: { courseId: string; title: string; reason: string; kind: "behavior" | "progression" }[] = [];
    for (const o of observations) {
      const cid = lessonByPattern[o.pattern]; const c = cat.find((x) => x.id === cid);
      if (c && !c.certified && !recs.some((r) => r.courseId === c.id)) recs.push({ courseId: c.id, title: c.title, reason: `Based on your trading: ${o.summary.split(".")[0]}.`, kind: "behavior" });
    }
    for (const lvl of ["beginner", "intermediate", "advanced"]) {
      const next = cat.find((c) => c.level === lvl && !c.certified && !recs.some((r) => r.courseId === c.id));
      if (next) { recs.push({ courseId: next.id, title: next.title, reason: next.progressPct ? `Continue where you left off (${next.progressPct}% complete).` : `Next step in the ${lvl} track.`, kind: "progression" }); break; }
    }
    return recs.slice(0, 5);
  }

  progressSummary(userId: string) {
    const cat = this.catalog(userId);
    return { coursesCompleted: cat.filter((c) => c.certified).length, totalCourses: cat.length, lessonsCompleted: cat.reduce((a, c) => a + c.lessons.filter((l) => l.completed).length, 0), totalLessons: cat.reduce((a, c) => a + c.lessons.length, 0), byLevel: ["beginner", "intermediate", "advanced"].map((l) => ({ level: l, completed: cat.filter((c) => c.level === l && c.certified).length, total: cat.filter((c) => c.level === l).length })) };
  }
}

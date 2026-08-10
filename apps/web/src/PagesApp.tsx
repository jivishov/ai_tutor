import { useMemo, useState, type FormEvent } from "react";

type Topic = "Mathematics" | "Physics" | "Chemistry" | "Biology" | "Other STEM";
type RouteStep = "intake" | "route" | "practice" | "review";

type Route = {
  diagnostic: string;
  practice: string;
  evidence: string;
};

const topics: Topic[] = ["Mathematics", "Physics", "Chemistry", "Biology", "Other STEM"];

function routeFor(topic: Topic, goal: string): Route {
  const goalPhrase = goal.trim() || "explain the reasoning clearly";
  const prompts: Record<Topic, Omit<Route, "evidence">> = {
    Mathematics: {
      diagnostic: "Which quantities, relationships, or representations are named in the question?",
      practice: "Write the relationship you would use, then explain why it fits before calculating."
    },
    Physics: {
      diagnostic: "Which system, quantities, and units must remain consistent in this situation?",
      practice: "State the governing principle, identify the known and unknown quantities, then check the units."
    },
    Chemistry: {
      diagnostic: "What particles, substances, quantities, or conservation rule does the question depend on?",
      practice: "Connect the observed change to a particle-level explanation and preserve units in every step."
    },
    Biology: {
      diagnostic: "Which structure, process, and causal link does the question ask you to connect?",
      practice: "Trace the mechanism from cause to effect and use the relevant biological vocabulary precisely."
    },
    "Other STEM": {
      diagnostic: "What is known, what must be found, and which evidence would make the conclusion credible?",
      practice: "Choose one defensible approach, show the intermediate reasoning, and check whether the conclusion answers the question."
    }
  };

  return {
    ...prompts[topic],
    evidence: `Use your own words to ${goalPhrase}. Name the evidence or principle you relied on, show one intermediate step, and state one check you used to judge the result.`
  };
}

export function PagesApp() {
  const [step, setStep] = useState<RouteStep>("intake");
  const [topic, setTopic] = useState<Topic>("Mathematics");
  const [question, setQuestion] = useState("");
  const [goal, setGoal] = useState("");
  const [response, setResponse] = useState("");
  const [checks, setChecks] = useState({ evidence: false, reasoning: false, check: false });
  const [notice, setNotice] = useState<string | null>(null);
  const route = useMemo(() => routeFor(topic, goal), [topic, goal]);

  function startRoute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!question.trim()) {
      setNotice("Add the STEM question you want to work on before starting a route.");
      return;
    }
    setNotice(null);
    setStep("route");
  }

  function continueToPractice() {
    setNotice(null);
    setStep("practice");
  }

  function finishRoute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!response.trim()) {
      setNotice("Write a short evidence statement before reviewing your route.");
      return;
    }
    setNotice(null);
    setStep("review");
  }

  function beginAgain() {
    setStep("intake");
    setQuestion("");
    setGoal("");
    setResponse("");
    setChecks({ evidence: false, reasoning: false, check: false });
    setNotice(null);
  }

  const complete = checks.evidence && checks.reasoning && checks.check;

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">Skip to main content</a>
      <header className="site-header">
        <a className="wordmark" href="#main" aria-label="Adaptive Learning Atlas home">
          <span className="wordmark-mark" aria-hidden="true">ALA</span>
          <span>Adaptive Learning Atlas</span>
        </a>
        <p className="browser-note">Browser-only learning guide</p>
      </header>

      <main id="main" tabIndex={-1}>
        <section className="hero" aria-labelledby="atlas-title">
          <div>
            <p className="eyebrow">A field guide for difficult questions</p>
            <h1 id="atlas-title">See the path.<br />Prove the learning.</h1>
            <p className="lede">Bring one mathematics or science question. This edition builds a focused, deterministic route in your browser - no account, upload, API key, or provider call required.</p>
          </div>
          <aside className="privacy-card" aria-label="Privacy boundary">
            <span className="privacy-card-marker" aria-hidden="true">01</span>
            <div><strong>Private by design</strong><p>Your entries stay in this browser tab and are discarded when you reset or close it.</p></div>
          </aside>
        </section>

        <nav className="route-progress" aria-label="Learning route progress">
          {(["intake", "route", "practice", "review"] as RouteStep[]).map((item, index) => <span key={item} aria-current={step === item ? "step" : undefined} className={step === item ? "active" : ""}>{String(index + 1).padStart(2, "0")} {item === "intake" ? "Question" : item === "route" ? "Route" : item === "practice" ? "Evidence" : "Review"}</span>)}
        </nav>

        {notice ? <p className="notice" role="status">{notice}</p> : null}

        {step === "intake" ? <section className="workspace-card" aria-labelledby="intake-title">
          <div className="workspace-heading"><p className="eyebrow">Start here</p><h2 id="intake-title">Confirm the question</h2><p>Use the original wording where possible. The route stays focused on the learning goal you name.</p></div>
          <form onSubmit={startRoute} className="form-grid">
            <label>Subject<select value={topic} onChange={(event) => setTopic(event.target.value as Topic)}>{topics.map((item) => <option key={item}>{item}</option>)}</select></label>
            <label>What do you want to be able to do? <input value={goal} onChange={(event) => setGoal(event.target.value)} placeholder="For example, explain why the graph changes" /></label>
            <label className="wide">Your question<textarea value={question} onChange={(event) => setQuestion(event.target.value)} rows={5} placeholder="Paste or write one question you want to understand." /></label>
            <button className="primary-action" type="submit">Build my learning route <span aria-hidden="true">-&gt;</span></button>
          </form>
        </section> : null}

        {step === "route" ? <section className="workspace-card" aria-labelledby="route-title">
          <div className="workspace-heading"><p className="eyebrow">Your route</p><h2 id="route-title">Find the useful starting point</h2><p className="question-quote">{question}</p></div>
          <ol className="route-list">
            <li><span>01</span><div><strong>Orient</strong><p>{route.diagnostic}</p></div></li>
            <li><span>02</span><div><strong>Work deliberately</strong><p>{route.practice}</p></div></li>
            <li><span>03</span><div><strong>Gather evidence</strong><p>{route.evidence}</p></div></li>
          </ol>
          <button className="primary-action" type="button" onClick={continueToPractice}>Write an evidence statement <span aria-hidden="true">-&gt;</span></button>
        </section> : null}

        {step === "practice" ? <section className="workspace-card" aria-labelledby="practice-title">
          <div className="workspace-heading"><p className="eyebrow">Evidence checkpoint</p><h2 id="practice-title">Build evidence that lasts</h2><p>{route.evidence}</p></div>
          <form onSubmit={finishRoute} className="form-grid">
            <label className="wide">Your explanation<textarea value={response} onChange={(event) => setResponse(event.target.value)} rows={7} placeholder="State your reasoning in your own words. A complete answer is not required; an honest starting point is useful evidence." /></label>
            <button className="primary-action" type="submit">Review my evidence <span aria-hidden="true">-&gt;</span></button>
          </form>
        </section> : null}

        {step === "review" ? <section className="workspace-card" aria-labelledby="review-title">
          <div className="workspace-heading"><p className="eyebrow">Honest review</p><h2 id="review-title">Decide what is supported now</h2><p>Read your statement once, then mark only the evidence you can genuinely stand behind.</p></div>
          <blockquote>{response}</blockquote>
          <fieldset className="evidence-checks"><legend>My statement...</legend>
            <label><input type="checkbox" checked={checks.evidence} onChange={(event) => setChecks((current) => ({ ...current, evidence: event.target.checked }))} /> names a relevant fact, quantity, relationship, or mechanism.</label>
            <label><input type="checkbox" checked={checks.reasoning} onChange={(event) => setChecks((current) => ({ ...current, reasoning: event.target.checked }))} /> shows at least one reasoning step, not only a final claim.</label>
            <label><input type="checkbox" checked={checks.check} onChange={(event) => setChecks((current) => ({ ...current, check: event.target.checked }))} /> includes a check, limit, unit check, or uncertainty I would revisit.</label>
          </fieldset>
          <p className={complete ? "completion complete" : "completion"}>{complete ? "Route complete: you have a concrete statement to review, refine, or discuss with a teacher." : "Keep the route open until each checked statement is true for your work."}</p>
          <button className="secondary-action" type="button" onClick={beginAgain}>Start another question</button>
        </section> : null}
      </main>

      <footer><span>Adaptive Learning Atlas - GitHub Pages edition</span><span>Runs entirely in your browser</span></footer>
    </div>
  );
}

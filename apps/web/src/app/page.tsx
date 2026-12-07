import Link from "next/link";

const modules = [
  {
    number: "01",
    title: "People",
    description:
      "Keep contact details, preferences, consent, and company affiliations together.",
    state: "Data service in progress",
  },
  {
    number: "02",
    title: "Accounts",
    description:
      "Build a clear picture of companies, ownership, addresses, and organizational links.",
    state: "Data service in progress",
  },
] as const;

export default function HomePage() {
  return (
    <main className="workbench">
      <header className="topbar">
        <Link aria-label="Uniflecta home" className="brand" href="/">
          <span aria-hidden="true" className="brand-mark">
            u
          </span>
          <span>uniflecta</span>
        </Link>
        <span className="workspace-label">RELATIONSHIP WORKSPACE</span>
      </header>

      <section aria-labelledby="page-title" className="hero">
        <p className="eyebrow">CUSTOMER RELATIONSHIPS</p>
        <h1 id="page-title">Make every relationship count.</h1>
        <p className="hero-copy">
          A connected view of the people and organizations that move your
          business forward.
        </p>
        <div className="build-status" role="status">
          <span aria-hidden="true" className="status-dot" />
          M01 foundation is underway
        </div>
        <form action="/auth/oidc/login" method="post">
          <label htmlFor="tenantId">Workspace ID</label>
          <input id="tenantId" name="tenantId" required pattern="[0-9a-fA-F-]{36}" />
          <input type="hidden" name="returnTo" value="/" />
          <button type="submit">Sign in securely</button>
        </form>
      </section>

      <section aria-label="Contacts and accounts" className="module-grid">
        {modules.map((module) => (
          <article className="module-card" key={module.number}>
            <div className="card-topline">
              <span className="module-number">{module.number}</span>
              <span className="card-arrow" aria-hidden="true">
                ↗
              </span>
            </div>
            <h2>{module.title}</h2>
            <p className="module-description">{module.description}</p>
            <div className="module-state">
              <span aria-hidden="true" className="state-indicator" />
              {module.state}
            </div>
          </article>
        ))}
      </section>

      <footer className="page-footer">
        <span>PEOPLE FIRST. CONTEXT ALWAYS.</span>
        <span>UNIFLECTA CRM</span>
      </footer>
    </main>
  );
}

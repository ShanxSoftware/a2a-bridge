import { cookies } from "next/headers";
import { runWithRequest, withDeadline } from "@/lib/budget";
import { FLASH_COOKIE, NOTICE_COOKIE, publicErrorMessage, SESSION_COOKIE } from "@/lib/http";
import { getHub } from "@/lib/server-hub";
import type { ErrorReport, Principal, PublicSeat, PublicStudio } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; added?: string }>;
}) {
  const query = await searchParams;
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  const flash = readFlash(jar.get(FLASH_COOKIE)?.value);
  const notice = jar.get(NOTICE_COOKIE)?.value;

  if (!token) {
    return (
      <main className="wrap">
        <h1>a2a-bridge</h1>
        <p>Sign in with the hub admin key to create studios, with an account key for first setup, or with a manager seat key after that.</p>
        {query.error === "unauthorised" ? <p className="error">That key was not recognised.</p> : null}
        <LoginForm />
      </main>
    );
  }

  try {
    return await runWithRequest(() => withDeadline(loadPanel(token, flash, query.error, notice)));
  } catch (error) {
    const message = publicErrorMessage(error, "The hub did not finish in time.");
    return (
      <main className="wrap">
        <h1>a2a-bridge</h1>
        <KeyFlash flash={flash} />
        <p className="error">{message}</p>
        <p>If a key is shown above, copy it now.</p>
        <LoginForm />
      </main>
    );
  }
}

async function loadPanel(
  token: string,
  flash: { seat: string; token: string } | null,
  queryError: string | undefined,
  notice: string | undefined,
) {
  const hub = await getHub();
  if (hub.isAdminToken(token)) {
    return loadAdminPanel(token, flash, queryError, notice);
  }

  let principal: Principal;
  try {
    principal = await hub.authenticate(token);
  } catch (error) {
    const message = publicErrorMessage(error, "That key was not recognised.");
    return (
      <main className="wrap">
        <h1>a2a-bridge</h1>
        <p className="error">{message}</p>
        <LoginForm />
      </main>
    );
  }

  if (principal.kind === "temp") {
    return (
      <main className="wrap">
        <Header />
        <p>This temporary address can message only the seat that invited it. Seat management stays with that account.</p>
        <Logout />
      </main>
    );
  }

  const canManage = principal.kind === "account" || principal.manager;
  let seats: PublicSeat[] = [];
  let reports: ErrorReport[] = [];
  let reportsFailed = false;
  if (canManage) {
    try {
      seats = await hub.listSeats(principal);
    } catch (error) {
      const message = publicErrorMessage(error, "The seat list could not be loaded.");
      return (
        <main className="wrap">
          <Header />
          <KeyFlash flash={flash} />
          <p className="error">{message}</p>
          <p>If a key is shown above, copy it now. Sign in again once the list loads, and remove the seat if you do not want it.</p>
          <Logout />
        </main>
      );
    }
    try {
      reports = await hub.listErrors(principal);
    } catch {
      reportsFailed = true;
    }
  }

  const who = principal.kind === "account" ? `${principal.studio} account key` : `${principal.studio} / ${principal.seat}`;

  return (
    <main className="wrap">
      <Header />
      <div className="head">
        <p>Signed in as {who}.</p>
        <Logout />
      </div>
      <KeyFlash flash={flash} />
      {queryError === "seat" ? (
        <p className="error">{notice || "That seat change was refused."}</p>
      ) : null}
      {canManage ? (
        <>
          <p>
            Authorised seats live here, not in the host environment. Mark a seat as manager so it can add the next
            seat itself.
          </p>
          <h2>Seats on this account</h2>
          {seats.length === 0 ? (
            <p>No seats are stored. A refused add does not leave a seat behind, so there is nothing to remove.</p>
          ) : (
            <p>These seats are saved. Remove one here when it should no longer use the hub.</p>
          )}
          {seats.map((seat) => (
            <SeatCard key={seat.seat} seat={seat} />
          ))}
          <AddForm />
          <ErrorList reports={reports} failed={reportsFailed} />
        </>
      ) : (
        <p>This seat can use the hub. A manager seat, or the account key, updates who else is authorised.</p>
      )}
    </main>
  );
}

async function loadAdminPanel(
  token: string,
  flash: { seat: string; token: string } | null,
  queryError: string | undefined,
  notice: string | undefined,
) {
  const hub = await getHub();
  let studios: PublicStudio[] = [];
  let reports: ErrorReport[] = [];
  let reportsFailed = false;
  try {
    studios = await hub.listStudios(token);
  } catch (error) {
    const message = publicErrorMessage(error, "The studio list could not be loaded.");
    return (
      <main className="wrap">
        <Header />
        <KeyFlash flash={flash} />
        <p className="error">{message}</p>
        <Logout />
      </main>
    );
  }
  try {
    reports = await hub.listErrorsForAdmin(token);
  } catch {
    reportsFailed = true;
  }

  return (
    <main className="wrap">
      <Header />
      <div className="head">
        <p>Signed in as the hub admin.</p>
        <Logout />
      </div>
      <KeyFlash flash={flash} />
      {queryError === "studio" ? <p className="error">{notice || "That studio change was refused."}</p> : null}
      <p>Studios live in the hub store. Create a studio here, copy the account key once, then sign in with that key to add seats.</p>
      <h2>Studios</h2>
      {studios.length === 0 ? <p>No studios are stored yet.</p> : <p>These studios are saved. Disable one when it should no longer use the hub.</p>}
      {studios.map((studio) => (
        <StudioCard key={studio.id} studio={studio} />
      ))}
      <CreateStudioForm />
      <ErrorList reports={reports} failed={reportsFailed} />
    </main>
  );
}

function Header() {
  return (
    <>
      <h1>a2a-bridge</h1>
      <p>Meeting room for authorised studio seats.</p>
    </>
  );
}

function LoginForm() {
  return (
    <form method="post" action="/api/session">
      <label>
        Key
        <input name="token" type="password" autoComplete="current-password" required />
      </label>
      <button type="submit">Sign in</button>
    </form>
  );
}

function Logout() {
  return (
    <form method="post" action="/api/session/logout">
      <button className="quiet" type="submit">Sign out</button>
    </form>
  );
}

function CreateStudioForm() {
  return (
    <form method="post" action="/api/admin/studios">
      <h2>Create a studio</h2>
      <label>
        Studio id
        <input name="id" type="text" required pattern="[A-Za-z0-9][A-Za-z0-9-]{0,31}" placeholder="alpha" />
      </label>
      <p className="muted">Lowercase letters, digits, and hyphens. The account key is shown once.</p>
      <label>
        Label
        <input name="label" type="text" placeholder="Alpha studio" />
      </label>
      <button type="submit">Create studio</button>
    </form>
  );
}

function StudioCard({ studio }: { studio: PublicStudio }) {
  return (
    <section className="seat">
      <h2>{studio.label ? `${studio.label} (${studio.id})` : studio.id}</h2>
      <p className="muted">{studio.disabled ? "This studio is disabled." : "This studio is active."} Created {studio.created_at}.</p>
      <form method="post" action={`/api/admin/studios/${studio.id}`}>
        <label>
          Label
          <input name="label" type="text" defaultValue={studio.label ?? ""} />
        </label>
        <div className="actions">
          <button type="submit">Save {studio.id}</button>
        </div>
      </form>
      <div className="actions">
        <form method="post" action={`/api/admin/studios/${studio.id}`}>
          <input type="hidden" name="_action" value="rotate" />
          <button className="quiet" type="submit">Issue a new account key</button>
        </form>
        <form method="post" action={`/api/admin/studios/${studio.id}`}>
          <input type="hidden" name="_action" value={studio.disabled ? "enable" : "disable"} />
          <button className="quiet" type="submit">{studio.disabled ? "Enable" : "Disable"}</button>
        </form>
      </div>
    </section>
  );
}

function AddForm() {
  return (
    <form method="post" action="/api/seats">
      <h2>Add a seat</h2>
      <label>
        Seat name
        <input name="seat" type="text" required pattern="[A-Za-z][A-Za-z0-9-]{0,31}" placeholder="editor" />
      </label>
      <p className="muted">Letters, digits, and hyphens. It is stored in lowercase. Leave the doorbell empty until the seat has a public webhook. An agent that should wake registers that URL from its own account. A standing agent seat with no webhook leaves it empty.</p>
      <label className="check">
        <input name="manager" type="checkbox" />
        Manager. This seat can authorise other seats.
      </label>
      <label>
        Doorbell URL
        <input name="doorbell_url" type="url" placeholder="https://example.test/wake" />
      </label>
      <label>
        Doorbell secret
        <input name="doorbell_secret" type="password" autoComplete="new-password" />
      </label>
      <button type="submit">Add seat</button>
    </form>
  );
}

function SeatCard({ seat }: { seat: PublicSeat }) {
  return (
    <section className="seat">
      <h2>{seat.seat}</h2>
      <form method="post" action={`/api/seats/${seat.seat}`}>
        <label className="check">
          <input name="manager" type="checkbox" defaultChecked={seat.manager} />
          Manager
        </label>
        <label>
          Doorbell URL
          <input name="doorbell_url" type="url" defaultValue={seat.doorbell_url ?? ""} />
        </label>
        <label>
          Replace doorbell secret
          <input name="doorbell_secret" type="password" autoComplete="new-password" placeholder="Leave blank to keep the current secret" />
        </label>
        <label className="check">
          <input name="clear_doorbell_secret" type="checkbox" />
          Clear doorbell secret
        </label>
        <p className="muted">{seat.doorbell_secret_set ? "A doorbell secret is set." : "No doorbell secret."} Use a public https address.</p>
        <div className="actions">
          <button type="submit">Save {seat.seat}</button>
        </div>
      </form>
      <div className="actions">
        <form method="post" action={`/api/seats/${seat.seat}`}>
          <input type="hidden" name="_action" value="rotate" />
          <button className="quiet" type="submit">Issue a new key</button>
        </form>
        <form method="post" action={`/api/seats/${seat.seat}`}>
          <input type="hidden" name="_action" value="remove" />
          <button className="quiet" type="submit">Remove</button>
        </form>
      </div>
    </section>
  );
}

function KeyFlash({ flash }: { flash: { seat: string; token: string } | null }) {
  if (!flash) return null;
  return (
    <section>
      <h2>Key for {flash.seat}</h2>
      <p>Copy this key now. It is not shown again.</p>
      <p className="key">{flash.token}</p>
    </section>
  );
}

function ErrorList({ reports, failed }: { reports: ErrorReport[]; failed: boolean }) {
  return (
    <section>
      <h2>Recent errors</h2>
      <p className="muted">
        Timeouts and unexpected failures are kept for 30 days. The latest 20 are shown. Copy one into a GitHub
        issue. The hub does not open issues itself. Seat keys, doorbell secrets, and message text are not stored.
      </p>
      {failed ? <p className="error">Recent errors could not be loaded. The list above is unchanged.</p> : null}
      {!failed && reports.length === 0 ? <p>No errors are stored.</p> : null}
      {reports.map((report) => (
        <article className="seat" key={report.id}>
          <h2>{report.code}</h2>
          <p className="muted">{report.at} · {report.method} {report.route}</p>
          <p>{report.message}</p>
          <p className="muted">Copy into a GitHub issue</p>
          <pre className="detail">{issueText(report)}</pre>
        </article>
      ))}
    </section>
  );
}

function issueText(report: ErrorReport): string {
  return [
    `Hub error ${report.fingerprint}`,
    "",
    `- When: ${report.at}`,
    `- Call: ${report.method} ${report.route}`,
    `- Code: ${report.code}`,
    `- Message: ${report.message}`,
    "",
    "Detail:",
    report.detail,
  ].join("\n");
}

function readFlash(value: string | undefined): { seat: string; token: string } | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as { seat?: string; token?: string };
    if (!parsed.seat || !parsed.token) return null;
    return { seat: parsed.seat, token: parsed.token };
  } catch {
    return null;
  }
}

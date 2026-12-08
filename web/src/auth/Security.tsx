import {
  associateWebAuthnCredential,
  deleteWebAuthnCredential,
  fetchMFAPreference,
  listWebAuthnCredentials,
  setUpTOTP,
  updateMFAPreference,
  verifyTOTPSetup,
  type AuthWebAuthnCredential,
} from "aws-amplify/auth";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { errorText } from "./ui";

/** Second factors: an authenticator app (TOTP MFA) and/or passkeys. */
export function Security({ email }: { email: string }) {
  const [totpOn, setTotpOn] = useState<boolean>();
  const [setup, setSetup] = useState<{ qr: string; secret: string }>();
  const [code, setCode] = useState("");
  const [passkeys, setPasskeys] = useState<AuthWebAuthnCredential[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const load = async () => {
    const [mfa, keys] = await Promise.all([fetchMFAPreference(), listWebAuthnCredentials()]);
    setTotpOn(mfa.enabled?.includes("TOTP") ?? false);
    setPasskeys(keys.credentials);
  };

  const run = (fn: () => Promise<void>) => async () => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    load().catch((e) => setError(errorText(e)));
  }, []);

  const startTotp = run(async () => {
    const out = await setUpTOTP();
    const uri = out.getSetupUri("Relay", email).toString();
    setSetup({ qr: await QRCode.toDataURL(uri, { margin: 1, width: 192 }), secret: out.sharedSecret });
  });

  const verifyTotp = run(async () => {
    await verifyTOTPSetup({ code: code.trim() });
    await updateMFAPreference({ totp: "PREFERRED" });
    setSetup(undefined);
    setCode("");
  });

  return (
    <div className="security">
      <h1>Security</h1>
      {error && <p className="error">{error}</p>}

      <section className="card">
        <h2>Authenticator app</h2>
        {totpOn === undefined ? null : totpOn ? (
          <>
            <p>On. Password sign-in asks for a code from your app.</p>
            <button disabled={busy} onClick={run(() => updateMFAPreference({ totp: "DISABLED" }))}>
              Turn off
            </button>
          </>
        ) : setup ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              verifyTotp();
            }}
          >
            <p>Scan with your authenticator app, then enter the code it shows.</p>
            <img src={setup.qr} alt="Authenticator QR code" width={192} height={192} />
            <p className="secret">
              Or enter key: <code>{setup.secret}</code>
            </p>
            <label>
              Code
              <input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                required
              />
            </label>
            <button type="submit" disabled={busy}>
              Verify and turn on
            </button>
          </form>
        ) : (
          <>
            <p>Off. Add a second step to password sign-in.</p>
            <button disabled={busy} onClick={startTotp}>
              Set up
            </button>
          </>
        )}
      </section>

      <section className="card">
        <h2>Passkeys</h2>
        <p>Sign in with Face ID, Touch ID, Windows Hello or a security key. No password or code needed.</p>
        {passkeys.length > 0 && (
          <ul className="keys">
            {passkeys.map((k) => (
              <li key={k.credentialId}>
                <span>
                  {k.friendlyCredentialName ?? "Passkey"}
                  {k.createdAt && <small> added {k.createdAt.toLocaleDateString()}</small>}
                </span>
                <button
                  className="link"
                  disabled={busy}
                  onClick={run(() => deleteWebAuthnCredential({ credentialId: k.credentialId! }))}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <button disabled={busy} onClick={run(() => associateWebAuthnCredential())}>
          Add passkey
        </button>
      </section>
    </div>
  );
}

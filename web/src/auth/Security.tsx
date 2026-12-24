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
import { createSignal, For, Match, onSettled, Show, Switch } from "solid-js";
import { errorText } from "./ui";

/** Second factors: an authenticator app (TOTP MFA) and/or passkeys. */
export function Security(props: { email: string }) {
  const [totpOn, setTotpOn] = createSignal<boolean>();
  const [setup, setSetup] = createSignal<{ qr: string; secret: string }>();
  const [code, setCode] = createSignal("");
  const [passkeys, setPasskeys] = createSignal<AuthWebAuthnCredential[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string>();

  const load = async () => {
    const [mfa, keys] = await Promise.all([fetchMFAPreference(), listWebAuthnCredentials()]);
    setTotpOn(mfa.enabled?.includes("TOTP") ?? false);
    setPasskeys(keys.credentials);
  };

  const run = (fn: () => Promise<unknown>) => async () => {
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

  onSettled(() => {
    load().catch((e) => setError(errorText(e)));
  });

  const startTotp = run(async () => {
    const out = await setUpTOTP();
    const uri = out.getSetupUri("Stephen", props.email).toString();
    setSetup({ qr: await QRCode.toDataURL(uri, { margin: 1, width: 192 }), secret: out.sharedSecret });
  });

  const verifyTotp = run(async () => {
    await verifyTOTPSetup({ code: code().trim() });
    await updateMFAPreference({ totp: "PREFERRED" });
    setSetup(undefined);
    setCode("");
  });

  return (
    <div class="security">
      <h1>Security</h1>
      <Show when={error()}>
        <p class="error">{error()}</p>
      </Show>

      <section class="card">
        <h2>Authenticator app</h2>
        <Switch>
          <Match when={totpOn() === true}>
            <p>On. Password sign-in asks for a code from your app.</p>
            <button disabled={busy()} onClick={run(() => updateMFAPreference({ totp: "DISABLED" }))}>
              Turn off
            </button>
          </Match>
          <Match when={totpOn() === false && setup()}>
            {(s) => (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  verifyTotp();
                }}
              >
                <p>Scan with your authenticator app, then enter the code it shows.</p>
                <img src={s().qr} alt="Authenticator QR code" width={192} height={192} />
                <p class="secret">
                  Or enter key: <code>{s().secret}</code>
                </p>
                <label>
                  Code
                  <input
                    value={code()}
                    onInput={(e) => setCode(e.currentTarget.value)}
                    inputmode="numeric"
                    autocomplete="one-time-code"
                    required
                  />
                </label>
                <button type="submit" disabled={busy()}>
                  Verify and turn on
                </button>
              </form>
            )}
          </Match>
          <Match when={totpOn() === false}>
            <p>Off. Add a second step to password sign-in.</p>
            <button disabled={busy()} onClick={startTotp}>
              Set up
            </button>
          </Match>
        </Switch>
      </section>

      <section class="card">
        <h2>Passkeys</h2>
        <p>Sign in with Face ID, Touch ID, Windows Hello or a security key. No password or code needed.</p>
        <Show when={passkeys().length > 0}>
          <ul class="keys">
            <For each={passkeys()}>
              {(k) => (
                <li>
                  <span>
                    {k.friendlyCredentialName ?? "Passkey"}
                    <Show when={k.createdAt}>{(d) => <small> added {d().toLocaleDateString()}</small>}</Show>
                  </span>
                  <button
                    class="link"
                    disabled={busy()}
                    onClick={run(() => deleteWebAuthnCredential({ credentialId: k.credentialId! }))}
                  >
                    Remove
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <button disabled={busy()} onClick={run(() => associateWebAuthnCredential())}>
          Add passkey
        </button>
      </section>
    </div>
  );
}

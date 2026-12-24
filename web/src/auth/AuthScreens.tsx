import {
  autoSignIn,
  confirmResetPassword,
  confirmSignIn,
  confirmSignUp,
  resendSignUpCode,
  resetPassword,
  signIn,
  signUp,
  type SignInOutput,
} from "aws-amplify/auth";
import { createSignal, Match, Switch } from "solid-js";
import { Card, Field } from "./ui";

type Screen = "signIn" | "passkey" | "signUp" | "confirmSignUp" | "forgot" | "reset" | "totp" | "newPassword";

const PASSWORD_HINT = "12+ characters with upper, lower and a digit.";

/**
 * Signed-out flows against the Cognito API (no hosted UI). On success Amplify
 * emits `signedIn` on the auth Hub and App switches to the signed-in view.
 */
export function AuthScreens(props: { signUpsClosed: boolean }) {
  const [screen, setScreen] = createSignal<Screen>("signIn");
  const [notice, setNotice] = createSignal<string>();
  const [email, setEmail] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [code, setCode] = createSignal("");

  const go = (next: Screen, msg?: string) => {
    setNotice(msg);
    setCode("");
    setScreen(next);
  };
  const link = (label: string, next: Screen) => (
    <button type="button" class="link" onClick={() => go(next)}>
      {label}
    </button>
  );

  /** Route the next sign-in step. DONE needs nothing: the Hub event takes over. */
  const handle = async ({ nextStep }: SignInOutput) => {
    switch (nextStep.signInStep) {
      case "DONE":
        return;
      case "CONFIRM_SIGN_IN_WITH_TOTP_CODE":
        return go("totp");
      case "CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED":
        setPassword("");
        return go("newPassword", `Welcome. Choose a password of your own. ${PASSWORD_HINT}`);
      case "CONFIRM_SIGN_UP":
        await resendSignUpCode({ username: email() });
        return go("confirmSignUp", "Verify your email first. We sent a new code.");
      case "RESET_PASSWORD":
        return go("forgot", "Reset your password to continue.");
      case "CONTINUE_SIGN_IN_WITH_FIRST_FACTOR_SELECTION":
        throw new Error("No passkey on this account yet. Sign in with your password, then add one.");
      default:
        throw new Error(`Unsupported sign-in step: ${nextStep.signInStep}`);
    }
  };

  return (
    <Switch>
      <Match when={screen() === "signIn"}>
        <Card
          title="Sign in"
          submit="Sign in"
          notice={notice()}
          onSubmit={async () => handle(await signIn({ username: email(), password: password() }))}
          footer={
            <>
              {link("Use a passkey", "passkey")}
              {link("Forgot password?", "forgot")}
              {link("Create account", "signUp")}
            </>
          }
        >
          <Field label="Email" type="email" value={email()} onChange={setEmail} autocomplete="username webauthn" />
          <Field label="Password" type="password" value={password()} onChange={setPassword} autocomplete="current-password" />
        </Card>
      </Match>

      <Match when={screen() === "passkey"}>
        <Card
          title="Sign in with a passkey"
          submit="Continue"
          notice={notice()}
          onSubmit={async () =>
            handle(
              await signIn({
                username: email(),
                options: { authFlowType: "USER_AUTH", preferredChallenge: "WEB_AUTHN" },
              }),
            )
          }
          footer={link("Use a password", "signIn")}
        >
          <Field label="Email" type="email" value={email()} onChange={setEmail} autocomplete="username webauthn" />
        </Card>
      </Match>

      <Match when={screen() === "totp"}>
        <Card
          title="Authenticator code"
          submit="Verify"
          notice="Enter the 6-digit code from your authenticator app."
          onSubmit={async () => handle(await confirmSignIn({ challengeResponse: code().trim() }))}
          footer={link("Back", "signIn")}
        >
          <Field label="Code" value={code()} onChange={setCode} autocomplete="one-time-code" inputmode="numeric" />
        </Card>
      </Match>

      <Match when={screen() === "newPassword"}>
        <Card
          title="Choose your password"
          submit="Save and sign in"
          notice={notice()}
          onSubmit={async () => handle(await confirmSignIn({ challengeResponse: password() }))}
          footer={link("Back", "signIn")}
        >
          <Field label="New password" type="password" value={password()} onChange={setPassword} autocomplete="new-password" />
        </Card>
      </Match>

      <Match when={screen() === "signUp" && props.signUpsClosed}>
        <div class="card">
          <h2>New accounts are closed</h2>
          <p class="notice">
            This Stephen isn't taking sign-ups. Ask whoever runs it to invite you. If you have an account, sign in as usual.
          </p>
          <p class="notice">
            Is it yours? Run <code>bun run ops invite</code> with your email address, in the <code>infra</code> folder.
          </p>
          <div class="footer">{link("Back to sign in", "signIn")}</div>
        </div>
      </Match>

      <Match when={screen() === "signUp"}>
        <Card
          title="Create account"
          submit="Create account"
          notice={PASSWORD_HINT}
          onSubmit={async () => {
            await signUp({
              username: email(),
              password: password(),
              options: { userAttributes: { email: email() }, autoSignIn: true },
            });
            go("confirmSignUp", `We emailed a code to ${email()}.`);
          }}
          footer={link("Have an account? Sign in", "signIn")}
        >
          <Field label="Email" type="email" value={email()} onChange={setEmail} autocomplete="username" />
          <Field label="Password" type="password" value={password()} onChange={setPassword} autocomplete="new-password" />
        </Card>
      </Match>

      <Match when={screen() === "confirmSignUp"}>
        <Card
          title="Verify email"
          submit="Verify"
          notice={notice()}
          onSubmit={async () => {
            const { nextStep } = await confirmSignUp({ username: email(), confirmationCode: code().trim() });
            if (nextStep.signUpStep === "COMPLETE_AUTO_SIGN_IN") return handle(await autoSignIn());
            go("signIn", "Email verified. Sign in.");
          }}
          footer={
            <>
              <button
                type="button"
                class="link"
                onClick={() => resendSignUpCode({ username: email() }).then(() => setNotice("New code sent."))}
              >
                Resend code
              </button>
              {link("Back", "signIn")}
            </>
          }
        >
          <Field label="Code" value={code()} onChange={setCode} autocomplete="one-time-code" inputmode="numeric" />
        </Card>
      </Match>

      <Match when={screen() === "forgot"}>
        <Card
          title="Reset password"
          submit="Send code"
          notice={notice()}
          onSubmit={async () => {
            await resetPassword({ username: email() });
            go("reset", `If ${email()} has an account, we emailed it a code.`);
          }}
          footer={link("Back", "signIn")}
        >
          <Field label="Email" type="email" value={email()} onChange={setEmail} autocomplete="username" />
        </Card>
      </Match>

      <Match when={screen() === "reset"}>
        <Card
          title="Choose a new password"
          submit="Reset password"
          notice={notice() ?? PASSWORD_HINT}
          onSubmit={async () => {
            await confirmResetPassword({ username: email(), confirmationCode: code().trim(), newPassword: password() });
            setPassword("");
            go("signIn", "Password changed. Sign in.");
          }}
          footer={link("Back", "signIn")}
        >
          <Field label="Code" value={code()} onChange={setCode} autocomplete="one-time-code" inputmode="numeric" />
          <Field label="New password" type="password" value={password()} onChange={setPassword} autocomplete="new-password" />
        </Card>
      </Match>
    </Switch>
  );
}

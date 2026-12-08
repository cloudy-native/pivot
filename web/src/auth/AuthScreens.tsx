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
import { useState } from "react";
import { Card, Field } from "./ui";

type Screen = "signIn" | "passkey" | "signUp" | "confirmSignUp" | "forgot" | "reset" | "totp";

const PASSWORD_HINT = "12+ characters with upper, lower and a digit.";

/**
 * Signed-out flows against the Cognito API (no hosted UI). On success Amplify
 * emits `signedIn` on the auth Hub and App switches to the signed-in view.
 */
export function AuthScreens() {
  const [screen, setScreen] = useState<Screen>("signIn");
  const [notice, setNotice] = useState<string>();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");

  const go = (next: Screen, msg?: string) => {
    setNotice(msg);
    setCode("");
    setScreen(next);
  };
  const link = (label: string, next: Screen) => (
    <button type="button" className="link" onClick={() => go(next)}>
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
      case "CONFIRM_SIGN_UP":
        await resendSignUpCode({ username: email });
        return go("confirmSignUp", "Verify your email first. We sent a new code.");
      case "RESET_PASSWORD":
        return go("forgot", "Reset your password to continue.");
      case "CONTINUE_SIGN_IN_WITH_FIRST_FACTOR_SELECTION":
        throw new Error("No passkey on this account yet. Sign in with your password, then add one.");
      default:
        throw new Error(`Unsupported sign-in step: ${nextStep.signInStep}`);
    }
  };

  switch (screen) {
    case "signIn":
      return (
        <Card
          title="Sign in"
          submit="Sign in"
          notice={notice}
          onSubmit={async () => handle(await signIn({ username: email, password }))}
          footer={
            <>
              {link("Use a passkey", "passkey")}
              {link("Forgot password?", "forgot")}
              {link("Create account", "signUp")}
            </>
          }
        >
          <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="username webauthn" />
          <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" />
        </Card>
      );

    case "passkey":
      return (
        <Card
          title="Sign in with a passkey"
          submit="Continue"
          notice={notice}
          onSubmit={async () =>
            handle(
              await signIn({
                username: email,
                options: { authFlowType: "USER_AUTH", preferredChallenge: "WEB_AUTHN" },
              }),
            )
          }
          footer={link("Use a password", "signIn")}
        >
          <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="username webauthn" />
        </Card>
      );

    case "totp":
      return (
        <Card
          title="Authenticator code"
          submit="Verify"
          notice="Enter the 6-digit code from your authenticator app."
          onSubmit={async () => handle(await confirmSignIn({ challengeResponse: code.trim() }))}
          footer={link("Back", "signIn")}
        >
          <Field label="Code" value={code} onChange={setCode} autoComplete="one-time-code" inputMode="numeric" />
        </Card>
      );

    case "signUp":
      return (
        <Card
          title="Create account"
          submit="Create account"
          notice={PASSWORD_HINT}
          onSubmit={async () => {
            await signUp({
              username: email,
              password,
              options: { userAttributes: { email }, autoSignIn: true },
            });
            go("confirmSignUp", `We emailed a code to ${email}.`);
          }}
          footer={link("Have an account? Sign in", "signIn")}
        >
          <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="username" />
          <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="new-password" />
        </Card>
      );

    case "confirmSignUp":
      return (
        <Card
          title="Verify email"
          submit="Verify"
          notice={notice}
          onSubmit={async () => {
            const { nextStep } = await confirmSignUp({ username: email, confirmationCode: code.trim() });
            if (nextStep.signUpStep === "COMPLETE_AUTO_SIGN_IN") return handle(await autoSignIn());
            go("signIn", "Email verified. Sign in.");
          }}
          footer={
            <>
              <button
                type="button"
                className="link"
                onClick={() => resendSignUpCode({ username: email }).then(() => setNotice("New code sent."))}
              >
                Resend code
              </button>
              {link("Back", "signIn")}
            </>
          }
        >
          <Field label="Code" value={code} onChange={setCode} autoComplete="one-time-code" inputMode="numeric" />
        </Card>
      );

    case "forgot":
      return (
        <Card
          title="Reset password"
          submit="Send code"
          notice={notice}
          onSubmit={async () => {
            await resetPassword({ username: email });
            go("reset", `If ${email} has an account, we emailed it a code.`);
          }}
          footer={link("Back", "signIn")}
        >
          <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="username" />
        </Card>
      );

    case "reset":
      return (
        <Card
          title="Choose a new password"
          submit="Reset password"
          notice={notice ?? PASSWORD_HINT}
          onSubmit={async () => {
            await confirmResetPassword({ username: email, confirmationCode: code.trim(), newPassword: password });
            setPassword("");
            go("signIn", "Password changed. Sign in.");
          }}
          footer={link("Back", "signIn")}
        >
          <Field label="Code" value={code} onChange={setCode} autoComplete="one-time-code" inputMode="numeric" />
          <Field label="New password" type="password" value={password} onChange={setPassword} autoComplete="new-password" />
        </Card>
      );
  }
}

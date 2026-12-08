import type { JSX } from "@solidjs/web";
import { createSignal, Show } from "solid-js";

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Form card: runs `onSubmit`, shows its error, disables while busy. */
export function Card(props: {
  title: string;
  submit: string;
  onSubmit: () => Promise<void>;
  children: JSX.Element;
  footer: JSX.Element;
  notice?: string;
}) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string>();

  const handle = async (e: SubmitEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await props.onSubmit();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="card" onSubmit={handle}>
      <h2>{props.title}</h2>
      <Show when={props.notice}>
        <p class="notice">{props.notice}</p>
      </Show>
      {props.children}
      <Show when={error()}>
        <p class="error">{error()}</p>
      </Show>
      <button type="submit" disabled={busy()}>
        {busy() ? "…" : props.submit}
      </button>
      <div class="footer">{props.footer}</div>
    </form>
  );
}

export function Field(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  autocomplete?: JSX.InputHTMLAttributes<HTMLInputElement>["autocomplete"];
  required?: boolean;
  inputmode?: "numeric";
}) {
  return (
    <label>
      {props.label}
      <input
        type={props.type ?? "text"}
        value={props.value}
        onInput={(e) => props.onChange(e.currentTarget.value)}
        autocomplete={props.autocomplete}
        required={props.required ?? true}
        inputmode={props.inputmode}
      />
    </label>
  );
}

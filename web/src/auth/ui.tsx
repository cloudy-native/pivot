import { FormEvent, ReactNode, useState } from "react";

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Form card: runs `onSubmit`, shows its error, disables while busy. */
export function Card(props: {
  title: string;
  submit: string;
  onSubmit: () => Promise<void>;
  children: ReactNode;
  footer?: ReactNode;
  notice?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const handle = async (e: FormEvent) => {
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
    <form className="card" onSubmit={handle}>
      <h2>{props.title}</h2>
      {props.notice && <p className="notice">{props.notice}</p>}
      {props.children}
      {error && <p className="error">{error}</p>}
      <button type="submit" disabled={busy}>
        {busy ? "…" : props.submit}
      </button>
      {props.footer && <div className="footer">{props.footer}</div>}
    </form>
  );
}

export function Field(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  autoComplete?: string;
  required?: boolean;
  inputMode?: "numeric";
}) {
  return (
    <label>
      {props.label}
      <input
        type={props.type ?? "text"}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        autoComplete={props.autoComplete}
        required={props.required ?? true}
        inputMode={props.inputMode}
      />
    </label>
  );
}

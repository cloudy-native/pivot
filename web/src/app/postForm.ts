/**
 * Leave the app by posting a form to another site. Resolves only if the person comes back to this page with the
 * browser's Back button. Rejects if the browser refuses, which it otherwise does without a word: the
 * Content-Security-Policy (infra/lib/constructs/web.ts) names the sites a form may go to.
 */
export function postForm(url: string, fields: Record<string, string>, wait = 20_000): Promise<void> {
  const host = new URL(url).host;
  const form = document.createElement("form");
  form.method = "post";
  form.action = url;
  for (const [name, value] of Object.entries(fields)) {
    const field = document.createElement("input");
    field.type = "hidden";
    field.name = name;
    field.value = value;
    form.append(field);
  }
  return new Promise<void>((resolve, reject) => {
    const off = new AbortController();
    const { signal } = off;
    const end = (finish: () => void) => {
      clearTimeout(timer);
      off.abort();
      form.remove();
      finish();
    };
    const timer = setTimeout(() => end(() => reject(new Error(`${host} didn't open. Try again.`))), wait);
    document.addEventListener(
      "securitypolicyviolation",
      (e) => {
        if (e.effectiveDirective === "form-action")
          end(() => reject(new Error(`this Stephen's security settings don't let the browser go to ${host}.`)));
      },
      { signal },
    );
    // Gone. The page may be kept for Back, with its timers.
    addEventListener("pagehide", () => clearTimeout(timer), { signal });
    addEventListener("pageshow", (e) => e.persisted && end(resolve), { signal });
    document.body.append(form);
    form.submit();
  });
}

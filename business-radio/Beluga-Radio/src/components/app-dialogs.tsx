"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { AudioLines, X } from "lucide-react";

export type AppDialogField = {
  name: string;
  label: string;
  type?: "text" | "email" | "tel" | "number" | "select" | "textarea";
  value?: string;
  placeholder?: string;
  required?: boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<{ label: string; value: string }>;
};

type PromptOptions = { title?: string; description?: string; placeholder?: string; type?: AppDialogField["type"]; required?: boolean; confirmLabel?: string };
type FormOptions = { title: string; description?: string; fields: AppDialogField[]; confirmLabel?: string };
type DialogRequest = {
  mode: "prompt" | "form" | "confirm" | "alert";
  title: string;
  description?: string;
  fields?: AppDialogField[];
  confirmLabel?: string;
};
type DialogResult = string | Record<string, string> | boolean | null | undefined;
type DialogContextValue = {
  prompt: (label: string, initial?: string, options?: PromptOptions) => Promise<string | null>;
  form: (options: FormOptions) => Promise<Record<string, string> | null>;
  confirm: (message: string, options?: { title?: string; confirmLabel?: string }) => Promise<boolean>;
  alert: (message: string, title?: string) => Promise<void>;
};

const DialogContext = createContext<DialogContextValue | null>(null);

export function AppDialogsProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<DialogRequest | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const resolver = useRef<((result: DialogResult) => void) | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const firstField = useRef<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null>(null);

  const open = useCallback((next: DialogRequest) => new Promise<DialogResult>(resolve => {
    if (resolver.current) resolver.current(null);
    resolver.current = resolve;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setValues(Object.fromEntries((next.fields ?? []).map(field => [field.name, field.value ?? ""])));
    setRequest(next);
  }), []);

  const finish = useCallback((result: DialogResult) => {
    resolver.current?.(result);
    resolver.current = null;
    setRequest(null);
    requestAnimationFrame(() => opener.current?.focus());
  }, []);

  const prompt = useCallback(async (label: string, initial = "", options: PromptOptions = {}) => {
    const result = await open({
      mode: "prompt",
      title: options.title || "A quick detail",
      description: options.description,
      confirmLabel: options.confirmLabel || "Continue",
      fields: [{ name: "value", label, value: initial, type: options.type || "text", placeholder: options.placeholder, required: options.required ?? true }],
    });
    return typeof result === "string" ? result : null;
  }, [open]);

  const form = useCallback(async ({ title, description, fields, confirmLabel = "Save" }: FormOptions) => {
    const result = await open({ mode: "form", title, description, fields, confirmLabel });
    return result && typeof result === "object" && !Array.isArray(result) ? result : null;
  }, [open]);

  const confirm = useCallback(async (message: string, options: { title?: string; confirmLabel?: string } = {}) => {
    const result = await open({ mode: "confirm", title: options.title || "Please confirm", description: message, confirmLabel: options.confirmLabel || "Continue" });
    return result === true;
  }, [open]);

  const alert = useCallback(async (message: string, title = "Beluga Radio") => {
    await open({ mode: "alert", title, description: message });
  }, [open]);

  useEffect(() => {
    if (!request) return;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setTimeout(() => firstField.current?.focus(), 20);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(request.mode === "confirm" ? false : null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = oldOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [request, finish]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!request) return;
    if (request.mode === "prompt") finish(values.value ?? "");
    else finish(values);
  };

  return <DialogContext.Provider value={{ prompt, form, confirm, alert }}>
    {children}
    {request && <div className="app-dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) finish(request.mode === "confirm" ? false : null); }}>
      <section className="app-dialog" role={request.mode === "alert" ? "alertdialog" : "dialog"} aria-modal="true" aria-labelledby="app-dialog-title" aria-describedby={request.description ? "app-dialog-description" : undefined}>
        <div className="app-dialog-head">
          <span className="app-dialog-mark"><AudioLines size={19}/></span>
          <div><span className="app-dialog-kicker">BELUGA RADIO</span><h2 id="app-dialog-title">{request.title}</h2></div>
          <button type="button" className="app-dialog-close" onClick={() => finish(request.mode === "confirm" ? false : null)} aria-label="Close"><X size={18}/></button>
        </div>
        {request.description && <p className="app-dialog-description" id="app-dialog-description">{request.description}</p>}
        {request.mode === "confirm" ? <div className="app-dialog-actions"><button type="button" className="button-secondary" onClick={() => finish(false)}>Cancel</button><button type="button" className="button-primary" onClick={() => finish(true)}>{request.confirmLabel}</button></div>
          : request.mode === "alert" ? <div className="app-dialog-actions"><button type="button" className="button-primary" onClick={() => finish(undefined)}>Got it</button></div>
          : <form onSubmit={submit} className="app-dialog-form">
            {(request.fields ?? []).map((field, index) => <label className="app-dialog-field" key={field.name}>
              <span>{field.label}{field.required && <i aria-hidden="true"> *</i>}</span>
              {field.type === "select" ? <select ref={index === 0 ? element => { firstField.current = element; } : undefined} required={field.required} value={values[field.name] ?? ""} onChange={event => setValues(current => ({ ...current, [field.name]: event.target.value }))}>
                <option value="" disabled>Select an option</option>{(field.options ?? []).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select> : field.type === "textarea" ? <textarea ref={index === 0 ? element => { firstField.current = element; } : undefined} required={field.required} placeholder={field.placeholder} value={values[field.name] ?? ""} onChange={event => setValues(current => ({ ...current, [field.name]: event.target.value }))} rows={3}/>
                : <input ref={index === 0 ? element => { firstField.current = element; } : undefined} type={field.type || "text"} required={field.required} min={field.min} max={field.max} step={field.step} placeholder={field.placeholder} value={values[field.name] ?? ""} onChange={event => setValues(current => ({ ...current, [field.name]: event.target.value }))}/>}
            </label>)}
            <div className="app-dialog-actions"><button type="button" className="button-secondary" onClick={() => finish(null)}>Cancel</button><button type="submit" className="button-primary">{request.confirmLabel || "Continue"}</button></div>
          </form>}
      </section>
    </div>}
  </DialogContext.Provider>;
}

export function useAppDialogs() {
  const context = useContext(DialogContext);
  if (!context) throw new Error("useAppDialogs must be used within AppDialogsProvider");
  return context;
}

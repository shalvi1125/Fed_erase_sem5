import { forwardRef, type InputHTMLAttributes, type TextareaHTMLAttributes, useId } from "react";

const INPUT =
  "w-full rounded-2xl border bg-ink-900/55 px-4 py-3 text-[15px] text-text placeholder:text-text-dim " +
  "outline-none transition-[border-color,box-shadow] duration-200 " +
  "focus:border-glow-300/70 focus:shadow-[0_0_0_4px_rgb(111_183_255/0.14)]";

interface FieldProps {
  label: string;
  error?: string | undefined;
  hint?: string | undefined;
}

export const TextField = forwardRef<HTMLInputElement, FieldProps & InputHTMLAttributes<HTMLInputElement>>(
  function TextField({ label, error, hint, className = "", id, ...props }, ref) {
    const auto = useId();
    const inputId = id ?? auto;
    const describedBy = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;
    return (
      <div className={className}>
        <label htmlFor={inputId} className="mb-1.5 block text-[13px] text-text-muted">
          {label}
        </label>
        <input
          ref={ref}
          id={inputId}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`${INPUT} ${error ? "border-danger/70" : "border-line"}`}
          {...props}
        />
        {error ? (
          <p id={`${inputId}-error`} role="alert" className="mt-1.5 text-[13px] text-danger">
            {error}
          </p>
        ) : hint ? (
          <p id={`${inputId}-hint`} className="mt-1.5 text-[12px] text-text-dim">
            {hint}
          </p>
        ) : null}
      </div>
    );
  },
);

export const TextArea = forwardRef<HTMLTextAreaElement, FieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function TextArea({ label, error, hint, className = "", id, ...props }, ref) {
    const auto = useId();
    const inputId = id ?? auto;
    return (
      <div className={className}>
        <label htmlFor={inputId} className="mb-1.5 block text-[13px] text-text-muted">
          {label}
        </label>
        <textarea
          ref={ref}
          id={inputId}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined}
          className={`${INPUT} min-h-24 resize-y ${error ? "border-danger/70" : "border-line"}`}
          {...props}
        />
        {error ? (
          <p id={`${inputId}-error`} role="alert" className="mt-1.5 text-[13px] text-danger">
            {error}
          </p>
        ) : hint ? (
          <p id={`${inputId}-hint`} className="mt-1.5 text-[12px] text-text-dim">
            {hint}
          </p>
        ) : null}
      </div>
    );
  },
);

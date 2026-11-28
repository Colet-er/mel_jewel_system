import { forwardRef, type InputHTMLAttributes, type LabelHTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/utils/cn";

export type InputVariant = "default" | "filled";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  hasError?: boolean;
  /** "filled": dark-grey field used by the order/reservation forms. */
  variant?: InputVariant;
}

/** Shared classes for the filled (dark-grey) field look; also used by <select>s. */
export const filledFieldClass =
  "h-10 w-full rounded-lg border border-white/[0.08] bg-[#262631] px-3 text-sm text-foreground placeholder:text-muted/60 transition-colors duration-150 hover:border-white/15 focus:border-primary/70 focus:bg-[#2a2a36] focus:ring-2 focus:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-60";

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, hasError, variant = "default", ...props },
  ref
) {
  return (
    <input
      ref={ref}
      aria-invalid={hasError || undefined}
      className={cn(
        variant === "filled"
          ? filledFieldClass
          : [
              "h-10 w-full rounded-lg border bg-background/55 px-3 text-sm text-foreground shadow-inner shadow-black/5 placeholder:text-muted/55",
              "transition-all duration-200 disabled:cursor-not-allowed disabled:bg-elevated/40 disabled:opacity-60",
              hasError
                ? "border-danger focus:ring-danger/15"
                : "border-white/10 hover:border-white/20 focus:border-primary focus:bg-background/80 focus:ring-4 focus:ring-primary/10",
            ],
        variant === "filled" && hasError && "border-danger focus:border-danger",
        className
      )}
      {...props}
    />
  );
});

Input.displayName = "Input";

/**
 * Colour coding for field labels (minimal: a small dot plus a tinted label).
 * - fb: Facebook identity (blue)
 * - neutral: names, items, general fields (grey)
 * - shipping: recipient / contact / address (muted slate-blue)
 * - payment: money fields (muted green)
 * - downpayment: the downpayment itself (green)
 * - balance: an outstanding amount (amber)
 */
export type FieldTone = "fb" | "neutral" | "shipping" | "payment" | "downpayment" | "balance";

export const FIELD_TONE_CLASSES: Record<FieldTone, { text: string; dot: string }> = {
  fb: { text: "text-sky-300", dot: "bg-sky-400" },
  neutral: { text: "text-zinc-300", dot: "bg-zinc-500" },
  shipping: { text: "text-slate-300", dot: "bg-slate-400" },
  payment: { text: "text-emerald-300/85", dot: "bg-emerald-600" },
  downpayment: { text: "text-emerald-300", dot: "bg-emerald-400" },
  balance: { text: "text-amber-300", dot: "bg-amber-400" },
};

export interface LabelProps extends LabelHTMLAttributes<HTMLLabelElement> {
  tone?: FieldTone;
}

export function Label({ className, tone, children, ...props }: LabelProps) {
  if (!tone) {
    return (
      <label className={cn("mb-1.5 block text-sm font-medium text-foreground", className)} {...props}>
        {children}
      </label>
    );
  }
  const colors = FIELD_TONE_CLASSES[tone];
  return (
    <label
      className={cn(
        "mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider",
        colors.text,
        className
      )}
      {...props}
    >
      <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", colors.dot)} aria-hidden />
      {children}
    </label>
  );
}

/** Read-only label + value pair using the same colour coding (View Order, summaries). */
export function FieldValue({
  label,
  tone = "neutral",
  children,
  className,
}: {
  label: string;
  tone?: FieldTone;
  children: ReactNode;
  className?: string;
}) {
  const colors = FIELD_TONE_CLASSES[tone];
  return (
    <div className={cn("min-w-0", className)}>
      <p className={cn("flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider", colors.text)}>
        <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", colors.dot)} aria-hidden />
        {label}
      </p>
      <div className="mt-1 break-words text-sm font-medium text-foreground">{children}</div>
    </div>
  );
}

/** Titled group of related fields. */
export function FieldSection({
  title,
  tone = "neutral",
  actions,
  children,
  className,
}: {
  title: string;
  tone?: FieldTone;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const colors = FIELD_TONE_CLASSES[tone];
  return (
    <section className={cn("rounded-xl border border-white/[0.07] bg-white/[0.015] p-4", className)}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className={cn("flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em]", colors.text)}>
          <span className={cn("h-3.5 w-[3px] rounded-full", colors.dot)} aria-hidden />
          {title}
        </h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

export interface FieldErrorProps {
  message?: string | null;
}

export function FieldError({ message }: FieldErrorProps) {
  if (!message) return null;
  return (
    <p role="alert" className="mt-1.5 text-xs text-danger">
      {message}
    </p>
  );
}

"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";

import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { Spinner } from "@/components/ui/states";

import { FormError, type FormFailure, failureFrom, useLimited } from "./rate-limit";
import { codeSchema, type CodeValues } from "./schemas";

/** One 6-digit authenticator code, submitted to `onCode`. */
export function CodeForm({
  submitLabel,
  onCode,
  failureMessages,
}: {
  submitLabel: string;
  onCode: (code: string) => Promise<void>;
  failureMessages?: Partial<Record<number, string>>;
}) {
  const [failure, setFailure] = useState<FormFailure>(null);
  const limited = useLimited(failure);
  const {
    register,
    handleSubmit,
    resetField,
    setFocus,
    formState: { errors, isSubmitting },
  } = useForm<CodeValues, unknown, { code: string }>({ resolver: zodResolver(codeSchema), defaultValues: { code: "" } });

  const send = async ({ code }: { code: string }) => {
    setFailure(null);
    try {
      await onCode(code);
    } catch (error) {
      setFailure(failureFrom(error, failureMessages));
      resetField("code");
      setFocus("code");
    }
  };

  return (
    <form noValidate onSubmit={(event) => void handleSubmit(send)(event)} className="space-y-4">
      <TextField
        label="Authenticator code"
        inputMode="numeric"
        autoComplete="one-time-code"
        autoFocus
        maxLength={7}
        placeholder="123 456"
        className="[&_input]:text-center [&_input]:font-mono [&_input]:text-[22px] [&_input]:tracking-[0.4em]"
        error={errors.code?.message}
        {...register("code")}
      />
      <FormError failure={failure} />
      <Button type="submit" size="lg" className="w-full" disabled={isSubmitting || limited}>
        {isSubmitting ? <Spinner label="Checking" /> : null}
        {isSubmitting ? "Checking…" : submitLabel}
      </Button>
    </form>
  );
}

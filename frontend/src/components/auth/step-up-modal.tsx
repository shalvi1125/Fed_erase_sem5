"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { Alert, Shield } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import { Spinner } from "@/components/ui/states";
import { api, call } from "@/lib/api/client";
import { ApiError, describeError, StepUpCancelled } from "@/lib/api/errors";
import { registerStepUpRequester, rememberStepUp } from "@/lib/auth/step-up";

import { codeField } from "./schemas";

const stepUpSchema = z.object({
  password: z.string().min(1, "Enter your password."),
  code: codeField,
});
type StepUpValues = z.infer<typeof stepUpSchema>;

interface Pending {
  resolve: (token: string) => void;
  reject: (error: Error) => void;
}

/**
 * Reusable step-up dialog. Mounted once (in Providers); the API layer opens it
 * whenever an action needs a fresh identity check (password + current TOTP code).
 */
export function StepUpHost() {
  const [open, setOpen] = useState(false);
  const pending = useRef<Pending | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<StepUpValues>({ resolver: zodResolver(stepUpSchema), defaultValues: { password: "", code: "" } });

  useEffect(
    () =>
      registerStepUpRequester(
        () =>
          new Promise<string>((resolve, reject) => {
            pending.current?.reject(new StepUpCancelled());
            pending.current = { resolve, reject };
            setFailure(null);
            reset();
            setOpen(true);
          }),
      ),
    [reset],
  );

  const close = () => {
    setOpen(false);
    pending.current?.reject(new StepUpCancelled());
    pending.current = null;
  };

  const send = async (values: StepUpValues) => {
    setFailure(null);
    try {
      const result = await call((headers) => api.POST("/auth/step-up", { body: values, headers }));
      rememberStepUp(result.step_up_token, result.expires_in);
      setOpen(false);
      pending.current?.resolve(result.step_up_token);
      pending.current = null;
      reset();
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        setFailure("That password and code didn't match. Check both and try again.");
      } else if (error instanceof ApiError && error.isRateLimited) {
        setFailure(`Too many attempts. Try again in ${error.retryAfter ?? 60}s.`);
      } else {
        setFailure(describeError(error));
      }
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title="Confirm it's you"
      description="This action is sensitive. Enter your password and the current code from your authenticator app. The check is valid for a few minutes."
    >
      <form noValidate onSubmit={(event) => void handleSubmit(send)(event)} className="space-y-4">
        <TextField label="Password" type="password" autoComplete="current-password" error={errors.password?.message} {...register("password")} />
        <TextField
          label="Authenticator code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          placeholder="123456"
          error={errors.code?.message}
          {...register("code")}
        />
        {failure ? (
          <p role="alert" className="flex items-center gap-2 text-[13px] text-danger">
            <Alert size={14} /> {failure}
          </p>
        ) : null}
        <div className="flex items-center justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? <Spinner label="Checking" /> : <Shield size={15} />} Confirm
          </Button>
        </div>
      </form>
    </Modal>
  );
}

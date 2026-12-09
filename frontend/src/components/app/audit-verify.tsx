"use client";

import { useMutation } from "@tanstack/react-query";

import { shortHash } from "@/components/app/ui";
import { Button } from "@/components/ui/button";
import { Alert, Check, Shield } from "@/components/ui/icons";
import { api, call } from "@/lib/api/client";
import { describeError } from "@/lib/api/errors";

/** Re-walks the whole audit hash chain on the server and shows the verdict (platform admins and auditors). */
export function VerifyChain() {
  const verify = useMutation({ mutationFn: () => call((headers) => api.GET("/audit/verify", { headers })) });
  return (
    <div className="flex flex-col items-end gap-2">
      <Button variant="ghost" onClick={() => verify.mutate()} disabled={verify.isPending}>
        <Shield size={15} /> {verify.isPending ? "Verifying…" : "Verify hash chain"}
      </Button>
      {verify.data ? (
        verify.data.ok ? (
          <p role="status" className="flex items-center gap-1.5 text-[12.5px] text-success">
            <Check size={14} /> Chain intact: {verify.data.checked.toLocaleString()} entries checked · head {shortHash(verify.data.head_hash, 12)}
          </p>
        ) : (
          <p role="alert" className="max-w-[48ch] text-right text-[12.5px] text-danger">
            Chain broken after {verify.data.checked.toLocaleString()} entries:{" "}
            {verify.data.first_broken ? JSON.stringify(verify.data.first_broken) : "unknown entry"}
          </p>
        )
      ) : null}
      {verify.error ? (
        <p role="alert" className="flex items-center gap-1.5 text-[12.5px] text-danger">
          <Alert size={14} /> {describeError(verify.error)}
        </p>
      ) : null}
    </div>
  );
}

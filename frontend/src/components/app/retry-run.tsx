"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Alert, Refresh } from "@/components/ui/icons";
import { api, call } from "@/lib/api/client";
import { describeError } from "@/lib/api/errors";

/**
 * Runs an approved deletion again after its run stopped with an error or was
 * interrupted (same request, same model, a new job). Asks for the password and
 * code first, then opens the new run in the Theater.
 */
export function RetryRun({ requestId }: { requestId: string }) {
  const client = useQueryClient();
  const router = useRouter();
  const retry = useMutation({
    mutationFn: () =>
      call((headers) => api.POST("/deletion-requests/{request_id}/retry", { params: { path: { request_id: requestId } }, headers }), {
        stepUp: true,
      }),
    onSuccess: (request) => {
      void client.invalidateQueries({ queryKey: ["deletions"] });
      void client.invalidateQueries({ queryKey: ["jobs"] });
      if (request.unlearn_job_id) router.push(`/unlearning/${request.unlearn_job_id}`);
    },
  });
  return (
    <div>
      <Button onClick={() => retry.mutate()} disabled={retry.isPending}>
        <Refresh size={15} /> {retry.isPending ? "Starting…" : "Run it again"}
      </Button>
      {retry.error ? (
        <p role="alert" className="mt-2 flex items-center gap-2 text-[13px] text-danger">
          <Alert size={14} /> {describeError(retry.error)}
        </p>
      ) : null}
    </div>
  );
}

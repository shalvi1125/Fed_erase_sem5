"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Alert, Refresh } from "@/components/ui/icons";
import { api, call } from "@/lib/api/client";
import { describeError } from "@/lib/api/errors";

/**
 * Lets a hospital whose data was unlearned take part in the next training run again.
 * Asks for the password and code first; the current model is unchanged until then.
 */
export function RejoinHospital({ hospitalId }: { hospitalId: string }) {
  const client = useQueryClient();
  const rejoin = useMutation({
    mutationFn: () =>
      call((headers) => api.POST("/hospitals/{hospital_id}/rejoin", { params: { path: { hospital_id: hospitalId } }, headers }), {
        stepUp: true,
      }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["hospitals"] }),
  });
  return (
    <span className="flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={() => rejoin.mutate()}
        disabled={rejoin.isPending}
        className="flex items-center gap-1.5 rounded-full border border-glow-300/60 px-3 py-1 text-[12.5px] text-glow-100 hover:border-glow-300 disabled:opacity-60"
      >
        <Refresh size={13} /> {rejoin.isPending ? "Adding back…" : "Let it rejoin"}
      </button>
      {rejoin.error ? (
        <span role="alert" className="flex items-center gap-1.5 text-[12px] text-danger">
          <Alert size={12} /> {describeError(rejoin.error)}
        </span>
      ) : null}
    </span>
  );
}

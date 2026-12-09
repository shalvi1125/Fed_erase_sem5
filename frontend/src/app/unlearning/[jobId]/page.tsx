"use client";

import { useParams } from "next/navigation";

import { Theater } from "@/components/theater/theater";

export default function UnlearningTheaterPage() {
  const { jobId } = useParams<{ jobId: string }>();
  return <Theater key={jobId} jobId={jobId} />;
}

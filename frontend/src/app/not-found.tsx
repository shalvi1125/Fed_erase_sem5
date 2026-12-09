import { AuthFrame } from "@/components/auth/auth-frame";
import { ButtonLink } from "@/components/ui/button";

export default function NotFound() {
  return (
    <AuthFrame eyebrow="404" before="This page is" accent="missing" after="." description="The address may be mistyped, or the page may have moved.">
      <div className="flex flex-wrap justify-center gap-3">
        <ButtonLink href="/">Back to the start</ButtonLink>
        <ButtonLink href="/app" variant="ghost">
          Open dashboard
        </ButtonLink>
      </div>
    </AuthFrame>
  );
}

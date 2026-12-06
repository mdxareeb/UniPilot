import { PageHeader } from "@/components/app/PageHeader";
import { motionIndex } from "@/components/motion/stagger";
import { Card } from "@/components/ui/Card";
import { Container } from "@/components/ui/Container";
import { getOnboardingState } from "@/lib/data/onboarding";
import {
  academicYearLabel,
  semesterLabel,
} from "@/lib/data/onboardingValues";
import { requireOnboardedUser } from "@/lib/onboarding/gate";
import { AiProviderCard } from "./_components/AiProviderCard";

/**
 * Profile and AI provider settings.
 *
 * The page is deliberately narrow: read-only academic details (the onboarding
 * flow owns those edits) and the BYOK card, which is the one mutating surface.
 * `requireOnboardedUser` keeps guests out; the API route re-checks the session
 * and same-origin before touching the credential.
 */
export default async function SettingsPage() {
  const user = await requireOnboardedUser("/settings");
  const { profile } = await getOnboardingState(user.id);

  const fullName =
    [profile?.first_name, profile?.last_name]
      .map((part) => part?.trim())
      .filter((part): part is string => Boolean(part))
      .join(" ") || "Your account";

  const details: Array<{ label: string; value: string }> = [
    { label: "Email", value: user.email ?? "No email" },
    { label: "Institution", value: profile?.institution?.trim() || "Not set" },
    { label: "Program", value: profile?.course_program?.trim() || "Not set" },
    {
      label: "Year & semester",
      value:
        [
          academicYearLabel(profile?.academic_year),
          semesterLabel(profile?.semester),
        ]
          .filter((value): value is string => Boolean(value))
          .join(" · ") || "Not set",
    },
    { label: "Timezone", value: profile?.timezone ?? "UTC" },
  ];

  return (
    <Container className="flex min-w-0 flex-col gap-6 py-6 md:gap-8 md:py-8">
      <PageHeader
        eyebrow="Settings"
        title="Profile & AI"
        description="Your academic details and the AI provider used for Ask AI."
      />

      <section data-enter="scale" style={motionIndex(1)}>
        <Card className="flex min-w-0 flex-col gap-5 p-5 sm:p-6">
          <div className="flex min-w-0 flex-col gap-1">
            <h2 className="text-headline-md">Profile</h2>
            <p className="text-body-md text-muted-foreground">
              {fullName}
            </p>
          </div>
          <dl className="grid min-w-0 gap-4 sm:grid-cols-2">
            {details.map((detail) => (
              <div key={detail.label} className="flex min-w-0 flex-col gap-1">
                <dt className="text-label-caps uppercase text-muted-foreground">
                  {detail.label}
                </dt>
                <dd className="min-w-0 break-words text-body-md text-foreground">
                  {detail.value}
                </dd>
              </div>
            ))}
          </dl>
        </Card>
      </section>

      <section data-enter="scale" style={motionIndex(2)}>
        <AiProviderCard />
      </section>
    </Container>
  );
}

import Link from "next/link";
import { PageHeader } from "@/components/app/PageHeader";
import { motionIndex } from "@/components/motion/stagger";
import { Button } from "@/components/ui/Button";
import { ButtonLink } from "@/components/ui/ButtonLink";
import { Card } from "@/components/ui/Card";
import { Container } from "@/components/ui/Container";
import { Input } from "@/components/ui/Input";
import { getWorkspaceAccess } from "@/lib/onboarding/gate";
import { searchPeople } from "@/lib/data/whatsappPeople";

function shortDate(iso: string | null): string {
  if (iso === null) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat("en", {
        day: "numeric",
        month: "short",
      }).format(date);
}

function personHref(key: string): string {
  return `/integrations/whatsapp-people/${encodeURIComponent(key)}`;
}

/**
 * The web's read-only people search. A plain GET form keeps the page
 * server-rendered and shareable; the mobile app owns imports and summary
 * generation.
 */
export default async function WhatsAppPeoplePage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const access = await getWorkspaceAccess();
  const params = await searchParams;
  const q =
    typeof params.q === "string"
      ? params.q.slice(0, 100)
      : Array.isArray(params.q)
        ? (params.q[0] ?? "").slice(0, 100)
        : "";

  if (!access) {
    return (
      <Container className="flex min-w-0 flex-col gap-6 py-6 md:gap-8 md:py-8">
        <PageHeader
          eyebrow="WhatsApp"
          title="People"
          description="Search the people in your college groups and read their stored messages."
        />
        <Card variant="compact" className="bg-glass p-4 backdrop-blur-md">
          <p className="text-label-sm text-muted-foreground">
            Sign in to search the people in your college groups.
          </p>
          <div className="mt-3">
            <ButtonLink href="/login" variant="outline" size="sm">
              Sign in
            </ButtonLink>
          </div>
        </Card>
      </Container>
    );
  }

  const people = await searchPeople(access.id, q, 30);

  return (
    <Container className="flex min-w-0 flex-col gap-6 py-6 md:gap-8 md:py-8">
      <PageHeader
        eyebrow="WhatsApp"
        title="People"
        description="Find a classmate and read everything they posted, with dates and materials. Read-only on the web; chat imports and new AI summaries are created in the mobile app."
        secondaryAction={
          <ButtonLink
            href="/integrations"
            variant="outline"
            size="sm"
          >
            Integrations
          </ButtonLink>
        }
      />

      <form
        method="get"
        data-enter="fade"
        style={motionIndex(1)}
        className="flex min-w-0 flex-wrap items-end gap-2"
      >
        <label htmlFor="people-search" className="sr-only">
          Search people
        </label>
        <Input
          id="people-search"
          name="q"
          defaultValue={q}
          placeholder="Search by name"
          size="md"
          className="min-w-0 flex-1 sm:max-w-sm"
        />
        <Button type="submit" variant="outline" size="md">
          Search
        </Button>
      </form>

      {people.length === 0 ? (
        <Card variant="compact" className="bg-glass p-4 backdrop-blur-md">
          <p className="text-label-sm text-muted-foreground">
            {q.trim() === ""
              ? "No people yet. Turn on a college group in the mobile app, or import a chat export there."
              : "No one matches that name. Try another spelling."}
          </p>
        </Card>
      ) : (
        <ul
          data-enter="scale"
          style={motionIndex(2)}
          className="grid min-w-0 list-none gap-3 sm:grid-cols-2"
        >
          {people.map((person) => (
            <li key={person.key} className="min-w-0">
              <Link
                href={personHref(person.key)}
                aria-label={`Open ${person.name}`}
                className="block h-full rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                <Card
                  variant="compact"
                  className="flex h-full min-w-0 flex-col gap-2 bg-glass p-4 backdrop-blur-md transition-colors hover:bg-glass-strong"
                >
                  <div className="flex min-w-0 items-baseline justify-between gap-3">
                    <h2 className="min-w-0 truncate text-body-lg font-semibold text-foreground">
                      {person.name}
                    </h2>
                    <span className="shrink-0 font-mono text-label-caps text-muted-foreground">
                      {shortDate(person.lastMessageAt)}
                    </span>
                  </div>
                  <p className="font-mono text-label-caps text-muted-foreground">
                    {person.isAdmin ? "Admin · " : ""}
                    {person.messageCount} message
                    {person.messageCount === 1 ? "" : "s"}
                    {person.materialCount > 0
                      ? ` · ${person.materialCount} material${person.materialCount === 1 ? "" : "s"}`
                      : ""}
                  </p>
                  {person.groups.length > 0 ? (
                    <p className="truncate text-label-sm text-muted-foreground">
                      {person.groups.join(" · ")}
                    </p>
                  ) : null}
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <p className="font-mono text-label-caps leading-relaxed text-muted-foreground">
        Live capture keeps 30 days. Imported chats stay until you delete the
        import. Only messages from groups you switched on, and chats you
        imported, are shown.
      </p>
    </Container>
  );
}

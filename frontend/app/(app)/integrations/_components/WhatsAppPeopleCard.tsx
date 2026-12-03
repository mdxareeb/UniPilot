import { Users } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink } from "@/components/ui/ButtonLink";
import { Card } from "@/components/ui/Card";
import { Divider } from "@/components/ui/Divider";

/**
 * The web's read-only door into the people dossier. Search and the timeline
 * live on a dedicated page; this card keeps the integrations grid honest about
 * what is available and where the mobile-only import lives.
 */
export function WhatsAppPeopleCard() {
  return (
    <Card
      variant="compact"
      className="flex h-full min-w-0 flex-col gap-3 bg-glass p-4 backdrop-blur-md"
    >
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-control border border-border bg-glass-subtle">
          <Users aria-hidden="true" className="size-5" />
        </span>
        <h2 className="min-w-0 text-body-lg font-semibold text-foreground">
          People
        </h2>
      </div>
      <p className="text-label-sm text-muted-foreground">
        Search the people in your college groups and read their stored messages,
        dates and materials. Read-only on the web.
      </p>
      <div className="mt-auto flex flex-col gap-2.5 pt-3">
        <Divider />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Badge variant="outline" size="sm">
            Archive + live
          </Badge>
          <ButtonLink
            href="/integrations/whatsapp-people"
            variant="outline"
            size="sm"
          >
            Open people
          </ButtonLink>
        </div>
      </div>
    </Card>
  );
}

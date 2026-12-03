import { Pressable, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ChevronLeft } from "lucide-react-native";

import { AppText } from "@/components/AppText";
import { Notice } from "@/components/Notice";
import { PageHeading } from "@/components/PageHeading";
import { Screen } from "@/components/Screen";
import { Surface } from "@/components/Surface";
import { AppButton } from "@/components/ui/AppButton";
import { SummaryCard } from "@/features/whatsappPeople/SummaryCard";
import { TimelineMessage } from "@/features/whatsappPeople/TimelineMessage";
import { usePerson } from "@/features/whatsappPeople/usePerson";
import {
  formatMessageDay,
  importSummary,
} from "@/features/whatsappPeople/values";
import { MotionEnter } from "@/motion/MotionEnter";
import { useTheme } from "@/theme/ThemeProvider";

function decodeKey(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * One person's dossier: AI summary, counts and the combined live + imported
 * timeline. The active page is the first 50 messages; older pages load on
 * demand so a long archive never blocks the first render.
 *
 * The dossier is keyed by the person on the screen below, so a different
 * person is a fresh mount rather than an in-place reset of stale state.
 */
function PersonDossier({ personKey }: { personKey: string }) {
  const theme = useTheme();
  const person = usePerson(personKey);
  const page = person.page;

  if (!person.configured) {
    return (
      <Notice tone="error">
        This build isn&apos;t connected to the UniPilot server, so this person
        can&apos;t load.
      </Notice>
    );
  }

  if (person.loading && page === null) {
    return (
      <AppText variant="mono" color={theme.colors.mutedForeground}>
        Loading messages…
      </AppText>
    );
  }

  if (person.error !== null && page === null) {
    return (
      <View style={{ gap: theme.spacing.sm }}>
        <Notice tone="error">{person.error}</Notice>
        <AppButton
          label="Try again"
          variant="secondary"
          onPress={() => void person.refresh()}
        />
      </View>
    );
  }

  if (page === null) {
    return (
      <Notice>
        That person isn&apos;t available. Refresh the People list and try again.
      </Notice>
    );
  }

  return (
    <>
      <PageHeading
        eyebrow="Person"
        title={page.profile.name}
        description={`${importSummary(page.profile)} · ${
          page.profile.groups.slice(0, 2).join(" · ") || "No group yet"
        }`}
        index={1}
        trailing={
          <AppButton
            label="Refresh"
            variant="ghost"
            size="sm"
            onPress={() => void person.refresh()}
          />
        }
      />

      <MotionEnter index={2}>
        <Surface
          fill="solid"
          elevation="raised"
          radius="card"
          padding={theme.spacing.lg}
          style={{ gap: theme.spacing.sm }}
        >
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              gap: theme.spacing.xl,
            }}
          >
            <View style={{ gap: 2 }}>
              <AppText variant="headlineMd">{page.profile.messageCount}</AppText>
              <AppText variant="caps" color={theme.colors.mutedForeground}>
                Messages
              </AppText>
            </View>
            <View style={{ gap: 2 }}>
              <AppText variant="headlineMd">{page.profile.materialCount}</AppText>
              <AppText variant="caps" color={theme.colors.mutedForeground}>
                Materials
              </AppText>
            </View>
            <View style={{ gap: 2 }}>
              <AppText variant="headlineMd">{page.profile.liveCount}</AppText>
              <AppText variant="caps" color={theme.colors.mutedForeground}>
                Live
              </AppText>
            </View>
            <View style={{ gap: 2 }}>
              <AppText variant="headlineMd">{page.profile.importCount}</AppText>
              <AppText variant="caps" color={theme.colors.mutedForeground}>
                Imported
              </AppText>
            </View>
          </View>
          <AppText variant="mono" color={theme.colors.mutedForeground}>
            {formatMessageDay(page.profile.firstMessageAt)} –{" "}
            {formatMessageDay(page.profile.lastMessageAt)}
          </AppText>
        </Surface>
      </MotionEnter>

      <SummaryCard
        summary={page.summary}
        busy={person.summaryBusy}
        error={person.summaryError}
        onRefresh={() => void person.requestSummary()}
      />

      <MotionEnter index={3}>
        <View style={{ gap: theme.spacing.sm }}>
          <AppText variant="caps" color={theme.colors.mutedForeground}>
            Messages
          </AppText>
          {page.messages.length === 0 ? (
            <Notice>
              No messages are stored for this person yet. Live capture starts
              when a group is switched on; an imported chat adds older history.
            </Notice>
          ) : (
            page.messages.map((message, index) => {
              const dayLabel = formatMessageDay(message.sentAt);
              const previous =
                index > 0
                  ? formatMessageDay(page.messages[index - 1].sentAt)
                  : null;
              return (
                <TimelineMessage
                  key={message.id}
                  message={message}
                  index={index}
                  showDay={dayLabel !== previous}
                  dayLabel={dayLabel}
                />
              );
            })
          )}
        </View>
      </MotionEnter>

      {person.error !== null ? (
        <Notice tone="error">{person.error}</Notice>
      ) : null}

      {page.nextCursor !== null ? (
        <AppButton
          label={person.loadingMore ? "Loading older…" : "Load older messages"}
          variant="secondary"
          onPress={() => void person.loadMore()}
          disabled={person.loadingMore}
        />
      ) : null}

      <AppText variant="mono" color={theme.colors.mutedForeground}>
        Live capture keeps 30 days. Imported chats stay until you delete the
        import. Only messages from groups you switched on, and chats you
        imported, are shown.
      </AppText>
    </>
  );
}

export default function WhatsAppPersonScreen() {
  const theme = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ key?: string | string[] }>();
  const rawKey = Array.isArray(params.key) ? params.key[0] : params.key ?? "";
  const key = decodeKey(rawKey);

  return (
    <Screen>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back to People"
        onPress={() => router.back()}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: theme.spacing.xs,
          alignSelf: "flex-start",
        }}
      >
        <ChevronLeft size={16} color={theme.colors.mutedForeground} />
        <AppText variant="label" color={theme.colors.mutedForeground}>
          People
        </AppText>
      </Pressable>

      {key === "" ? (
        <Notice>
          That person isn&apos;t available. Refresh the People list and try again.
        </Notice>
      ) : (
        <PersonDossier key={key} personKey={key} />
      )}
    </Screen>
  );
}

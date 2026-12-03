import { Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft } from "lucide-react-native";

import { AppText } from "@/components/AppText";
import { Input } from "@/components/Input";
import { Notice } from "@/components/Notice";
import { PageHeading } from "@/components/PageHeading";
import { Screen } from "@/components/Screen";
import { AppButton } from "@/components/ui/AppButton";
import { Card } from "@/components/ui/Card";
import { ImportChatCard } from "@/features/whatsappPeople/ImportChatCard";
import { PersonRow } from "@/features/whatsappPeople/PersonRow";
import { useImports } from "@/features/whatsappPeople/useImports";
import { usePeople } from "@/features/whatsappPeople/usePeople";
import { MotionEnter } from "@/motion/MotionEnter";
import { useTheme } from "@/theme/ThemeProvider";

/**
 * People: the searchable list of everyone captured from the student's college
 * groups, plus the archive import card. A person opens the dossier screen.
 */
export default function WhatsAppPeopleScreen() {
  const theme = useTheme();
  const router = useRouter();
  const people = usePeople();
  const imports = useImports();

  return (
    <Screen>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back to WhatsApp"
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
          WhatsApp
        </AppText>
      </Pressable>

      <PageHeading
        eyebrow="WhatsApp"
        title="People"
        description="Find a classmate and see everything they posted, with dates and materials."
        index={1}
        trailing={
          <AppButton
            label="Refresh"
            variant="ghost"
            size="sm"
            onPress={() => void people.refresh()}
          />
        }
      />

      {!people.configured ? (
        <MotionEnter index={2}>
          <Notice tone="error">
            This build isn&apos;t connected to the UniPilot server, so people
            can&apos;t load.
          </Notice>
        </MotionEnter>
      ) : (
        <>
          <MotionEnter index={2}>
            <Card padding={theme.spacing.lg}>
              <Input
                label="Search people"
                value={people.query}
                onChangeText={people.setQuery}
                placeholder="Type a name"
                autoCapitalize="words"
                returnKeyType="search"
              />
            </Card>
          </MotionEnter>

          {people.error !== null ? (
            <MotionEnter index={3}>
              <View style={{ gap: theme.spacing.sm }}>
                <Notice tone="error">{people.error}</Notice>
                <AppButton
                  label="Try again"
                  variant="secondary"
                  onPress={() => void people.refresh()}
                />
              </View>
            </MotionEnter>
          ) : null}

          {people.loading && people.people.length === 0 ? (
            <AppText variant="mono" color={theme.colors.mutedForeground}>
              Loading people…
            </AppText>
          ) : people.people.length === 0 ? (
            <MotionEnter index={3}>
              <Notice>
                {people.query.trim() === ""
                  ? "No people yet. Turn on a college group, or import a chat export below."
                  : "No one matches that name. Try another spelling."}
              </Notice>
            </MotionEnter>
          ) : (
            <View style={{ gap: theme.spacing.sm }}>
              {people.people.map((person, index) => (
                <PersonRow
                  key={person.key}
                  person={person}
                  index={index + 3}
                  onPress={() =>
                    router.push({
                      pathname: "/whatsapp-person/[key]",
                      params: { key: person.key },
                    })
                  }
                />
              ))}
            </View>
          )}

          <MotionEnter index={4}>
            <ImportChatCard state={imports} />
          </MotionEnter>
        </>
      )}
    </Screen>
  );
}

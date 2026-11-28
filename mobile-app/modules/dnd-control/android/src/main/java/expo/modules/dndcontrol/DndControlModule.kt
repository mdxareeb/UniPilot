package expo.modules.dndcontrol

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Priority-only Do Not Disturb for the Desk Companion.
 *
 * The phone owns DND; the ESP32 only mirrors the preference. The previous
 * interruption filter is persisted in SharedPreferences before a Focus session
 * starts, so a process death does not strand the phone in Priority mode.
 * Without Notification Policy Access every method degrades honestly: the JS
 * layer sees `false` and the UI offers the Android settings link.
 */
class DndControlModule : Module() {
  private val context: Context
    get() = requireNotNull(
      appContext.reactContext ?: appContext.currentActivity?.applicationContext
    ) { "DND control needs an Android application context." }

  private fun notifications(): NotificationManager =
    context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  private fun preferences() =
    context.getSharedPreferences("unipilot_dnd_control", Context.MODE_PRIVATE)

  override fun definition() = ModuleDefinition {
    Name("DndControl")

    AsyncFunction("hasPolicyAccess") {
      notifications().isNotificationPolicyAccessGranted
    }

    AsyncFunction("openPolicyAccessSettings") {
      val intent = Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
    }

    AsyncFunction("enablePriorityDnd") {
      val manager = notifications()
      if (!manager.isNotificationPolicyAccessGranted) {
        return@AsyncFunction false
      }

      val prefs = preferences()
      if (!prefs.contains(KEY_PREVIOUS_FILTER)) {
        val current = manager.currentInterruptionFilter
        if (current > 0) {
          prefs.edit().putInt(KEY_PREVIOUS_FILTER, current).apply()
        }
      }

      if (manager.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_PRIORITY) {
        manager.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_PRIORITY)
      }
      manager.currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_PRIORITY
    }

    AsyncFunction("restoreDnd") {
      val manager = notifications()
      if (!manager.isNotificationPolicyAccessGranted) {
        return@AsyncFunction false
      }

      val prefs = preferences()
      val saved = if (prefs.contains(KEY_PREVIOUS_FILTER)) {
        prefs.getInt(KEY_PREVIOUS_FILTER, -1)
      } else {
        -1
      }
      if (saved > 0) {
        manager.setInterruptionFilter(saved)
      }
      prefs.edit().remove(KEY_PREVIOUS_FILTER).apply()
      true
    }
  }

  private companion object {
    const val KEY_PREVIOUS_FILTER = "previous_interruption_filter"
  }
}

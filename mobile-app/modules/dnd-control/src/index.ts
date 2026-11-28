import { requireNativeModule } from "expo-modules-core";

export type DndControlNativeModule = {
  hasPolicyAccess(): Promise<boolean>;
  openPolicyAccessSettings(): Promise<void>;
  enablePriorityDnd(): Promise<boolean>;
  restoreDnd(): Promise<boolean>;
};

let native: DndControlNativeModule | null = null;
try {
  native = requireNativeModule<DndControlNativeModule>("DndControl");
} catch {
  // The module is Android-only; web/Jest and a not-yet-rebuilt dev client see
  // the honest unavailable state instead of a module-load crash.
}

export const dndControl = native;
export default native;

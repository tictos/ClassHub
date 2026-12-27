/**
 * Configuration des liens de distribution externes pour ClassMesh P2P.
 *
 * Dès que votre APK signé est publié sur GitHub Releases (ou votre lien Google Play Test),
 * renseignez simplement `VITE_ANDROID_APK_URL` / `VITE_PLAYSTORE_TEST_URL` dans `.env`
 * ou mettez directement les URLs par défaut ci-dessous.
 */

export interface AppDistributionConfig {
  /** Lien direct vers l'APK Android signé (ex. GitHub Releases: https://github.com/.../releases/latest/download/ClassMesh-P2P.apk) */
  androidSignedApkUrl: string;
  /** Lien d'inscription Testeur Google Play (ex. https://play.google.com/apps/testing/com.tictechdigital.classmesh) */
  playStoreTestingUrl: string;
  /** Lien vers le formulaire d'ajout d'email testeur avant accès Google Play */
  playStoreTesterSignupUrl?: string;
  /** Lien vers le Google Group des testeurs (facultatif, recommandé pour automatiser l'accès Play Store) */
  playStoreTestersGroupUrl: string;
  /** Lien externe optionnel vers l'installateur Windows x64 (.exe) sur GitHub Releases */
  windowsX64Url?: string;
  /** Lien externe optionnel vers l'installateur Windows ARM64 (.exe) sur GitHub Releases */
  windowsArm64Url?: string;
  /** Lien externe optionnel vers l'installateur macOS Apple Silicon (.dmg) sur GitHub Releases */
  macosArm64Url?: string;
}

const DEFAULT_PLAYSTORE_TEST_URL = 'https://play.google.com/apps/testing/com.tictechdigital.classmesh';
const DEFAULT_PLAYSTORE_GROUP_URL = 'https://groups.google.com/g/testeurs_des_applications';

const env =
  typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, string | undefined> }).env
    ? (import.meta as { env: Record<string, string | undefined> }).env
    : {};

export const APP_DISTRIBUTION: AppDistributionConfig = {
  androidSignedApkUrl: (env.VITE_ANDROID_APK_URL || '').trim(),
  playStoreTestingUrl: (env.VITE_PLAYSTORE_TEST_URL || DEFAULT_PLAYSTORE_TEST_URL).trim(),
  playStoreTesterSignupUrl: (env.VITE_PLAYSTORE_SIGNUP_URL || '').trim(),
  playStoreTestersGroupUrl: (env.VITE_PLAYSTORE_GROUP_URL || DEFAULT_PLAYSTORE_GROUP_URL).trim(),
  windowsX64Url: (env.VITE_WINDOWS_X64_URL || '').trim(),
  windowsArm64Url: (env.VITE_WINDOWS_ARM64_URL || '').trim(),
  macosArm64Url: (env.VITE_MACOS_ARM64_URL || '').trim(),
};

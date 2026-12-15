import { useFonts } from 'expo-font';

/**
 * Fonts are bundled into the app (only the four weights used), so they also work without internet in the car.
 * Required by file path: the package index would pull in every weight of every family.
 */
const FONTS = {
  SairaCondensed_700Bold: require('@expo-google-fonts/saira-condensed/700Bold/SairaCondensed_700Bold.ttf'),
  Saira_400Regular: require('@expo-google-fonts/saira/400Regular/Saira_400Regular.ttf'),
  Saira_600SemiBold: require('@expo-google-fonts/saira/600SemiBold/Saira_600SemiBold.ttf'),
  JetBrainsMono_400Regular: require('@expo-google-fonts/jetbrains-mono/400Regular/JetBrainsMono_400Regular.ttf'),
};

export function useAppFonts(): boolean {
  const [loaded, error] = useFonts(FONTS);
  // If a font fails to load, show the app with system fonts instead of a blank screen.
  return loaded || error !== null;
}

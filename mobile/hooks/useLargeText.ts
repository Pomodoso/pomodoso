import { useWindowDimensions } from 'react-native';

/**
 * True at the accessibility text sizes, where rows that sit side by side no
 * longer fit and have to wrap or stack. Follows the setting while the app runs.
 */
export function useLargeText(): boolean {
  return useWindowDimensions().fontScale > 1.6;
}

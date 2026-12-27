import { Ionicons } from '@expo/vector-icons';
import { BottomTabBar, Tabs } from 'expo-router/js-tabs';
import { View } from 'react-native';

import { MiniTimer } from '@/components/MiniTimer';
import { colors } from '@/constants/theme';

const TABS = [
  { name: 'index', title: 'Today', icon: 'time-outline' },
  { name: 'tasks', title: 'Tasks', icon: 'checkbox-outline' },
  { name: 'habits', title: 'Habits', icon: 'heart-outline' },
  { name: 'schedule', title: 'Schedule', icon: 'calendar-outline' },
  { name: 'apps', title: 'Apps', icon: 'grid-outline' },
] as const;

export default function TabLayout() {
  return (
    <Tabs
      // Above the bar, not floating over the screens: it can't cover a list's
      // last row or be covered by the add button.
      tabBar={props => (
        <View style={{ backgroundColor: colors.bg }}>
          <MiniTimer />
          <BottomTabBar {...props} />
        </View>
      )}
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.textTertiary,
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.border },
        tabBarLabelStyle: { fontSize: 11.5, fontWeight: '500' },
      }}>
      {TABS.map(tab => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: tab.title,
            tabBarIcon: ({ color, size }) => <Ionicons name={tab.icon} size={size} color={color} />,
          }}
        />
      ))}
    </Tabs>
  );
}

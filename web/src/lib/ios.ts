// Pomodoso for iPhone on the App Store.

export const APP_STORE_ID = '6806072931'
export const APP_STORE_URL = `https://apps.apple.com/app/pomodoso/id${APP_STORE_ID}`

/** The App Store screenshots (iPhone 6.9"), resized for the web. */
export const IOS_SHOTS = [
  { src: '/screenshots/ios/05-today.webp', alt: 'Pomodoso on iPhone: the Home tab with the Pomodoro timer and today’s priorities', label: 'Today' },
  { src: '/screenshots/ios/01-focus-session.webp', alt: 'A focus session running on a task, with Pause and Stop', label: 'Focus session' },
  { src: '/screenshots/ios/02-tasks.webp', alt: 'The Tasks tab: priorities, today’s tasks and the backlog', label: 'Tasks' },
  { src: '/screenshots/ios/03-habits.webp', alt: 'The Habits tab with daily habits and streaks', label: 'Habits' },
  { src: '/screenshots/ios/04-task-detail.webp', alt: 'A task’s detail with the time logged on it', label: 'Task detail' },
] as const

import { createRoot } from 'react-dom/client'
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AdminPage } from './Admin'
import { ShareOpen } from './ShareDialog'
import { createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { StudioShell } from './StudioShell'
import { GameIdea } from './GameIdea'
import { OrgProjects } from './GameLibrary'
import { GameDetails } from './GameDetails'
import { SharedConversation } from './ConversationShare'
import { ErrorView } from './ErrorView'
import '@fontsource/noto-sans/400.css'
import '@fontsource/noto-sans/500.css'
import '@fontsource/noto-sans-sc/400.css'
import '@fontsource/noto-sans-sc/500.css'
import { ApiError, meKey } from './api'
import './theme.css'

const signedOut = (error: Error) => {
  if (error instanceof ApiError && error.status === 401) queryClient.setQueryData(meKey, null)
}
const queryClient: QueryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
  queryCache: new QueryCache({ onError: signedOut }),
  mutationCache: new MutationCache({ onError: signedOut }),
})
const rootRoute = createRootRoute({ component: StudioShell })
const home = createRoute({ getParentRoute: () => rootRoute, path: '/', component: GameIdea })
const game = createRoute({ getParentRoute: () => rootRoute, path: '/projects/$projectId', component: GameDetails })
const org = createRoute({ getParentRoute: () => rootRoute, path: '/orgs/$orgId', component: OrgProjects })
const admin = createRoute({ getParentRoute: () => rootRoute, path: '/admin', component: AdminPage })
const share = createRoute({ getParentRoute: () => rootRoute, path: '/share/$token', component: ShareOpen })
const sharedConversation = createRoute({ getParentRoute: () => rootRoute, path: '/c/$token', component: SharedConversation })
const router = createRouter({ routeTree: rootRoute.addChildren([home, game, org, admin, share, sharedConversation]), defaultErrorComponent: ErrorView })

declare module '@tanstack/react-router' {
  interface Register { router: typeof router }
}

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>,
)

import { defineConfig } from 'vite'

// The dev server behind `go tool mygo dev`: it serves the pages from source and passes the rest to the studio,
// keeping the Host so that the studio sees one origin.
export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '^/((v1|play|p)/|install\\.)': { target: 'http://127.0.0.1:47780', ws: true } },
  },
})

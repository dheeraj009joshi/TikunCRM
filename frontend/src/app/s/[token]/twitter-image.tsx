/** Same car photo as opengraph-image. Config is declared here because Next.js ignores a re-exported runtime. */
export { default } from "./opengraph-image"

export const alt = "Vehicles for you"
export const size = { width: 1200, height: 630 }
export const contentType = "image/png"
export const runtime = "nodejs"
export const revalidate = 300

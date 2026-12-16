import { ImageResponse } from "next/og"
import { fetchStoryPhoto, STORY_SHARE_TEXT } from "@/lib/story-public"

export const alt = STORY_SHARE_TEXT
export const size = { width: 1200, height: 630 }
export const contentType = "image/png"
export const runtime = "nodejs"
export const revalidate = 300

type ImageProps = {
    params: Promise<{ token: string }>
}

async function photoDataUrl(url: string): Promise<string> {
    const res = await fetch(url, { cache: "no-store" })
    if (!res.ok) throw new Error("photo")
    const type = (res.headers.get("content-type") || "image/jpeg").split(";")[0]
    if (!type.startsWith("image/")) throw new Error("photo")
    const bytes = Buffer.from(await res.arrayBuffer())
    if (!bytes.length || bytes.length > 4_000_000) throw new Error("photo")
    return `data:${type};base64,${bytes.toString("base64")}`
}

export default async function Image({ params }: ImageProps) {
    const { token } = await params
    const photo = await fetchStoryPhoto(token)
    let src = ""
    if (photo) {
        try {
            src = await photoDataUrl(photo)
        } catch {
            src = ""
        }
    }

    return new ImageResponse(
        (
            <div
                style={{
                    width: "100%",
                    height: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: "#000000",
                    color: "#ffffff",
                    fontSize: 64,
                    fontWeight: 700,
                }}
            >
                {src ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={src} alt={STORY_SHARE_TEXT} width={1200} height={630} style={{ objectFit: "contain", width: "100%", height: "100%" }} />
                ) : (
                    STORY_SHARE_TEXT
                )}
            </div>
        ),
        { ...size },
    )
}

import type { Metadata } from "next"
import { StoryPlayer } from "./story-player"
import { fetchStoryPreview, storyShareCopy } from "@/lib/story-public"

type PageProps = {
    params: Promise<{ token: string }>
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
    const { token } = await params
    const preview = await fetchStoryPreview(token)
    const copy = storyShareCopy(preview.language, preview.customerName)
    return {
        title: { absolute: copy.title },
        description: copy.description,
        applicationName: copy.title,
        appleWebApp: {
            capable: true,
            title: copy.title,
            statusBarStyle: "default",
        },
        openGraph: {
            title: copy.title,
            description: copy.description,
            siteName: copy.title,
            type: "website",
        },
        twitter: {
            card: "summary_large_image",
            title: copy.title,
            description: copy.description,
        },
    }
}

export default async function InventoryStoryPage({ params }: PageProps) {
    const { token } = await params
    return <StoryPlayer token={token} />
}

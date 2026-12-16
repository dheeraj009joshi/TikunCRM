import type { Metadata } from "next"
import { StoryPlayer } from "./story-player"
import { fetchStoryPreview, storyShareTitle } from "@/lib/story-public"

type PageProps = {
    params: Promise<{ token: string }>
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
    const { token } = await params
    const preview = await fetchStoryPreview(token)
    const title = storyShareTitle(preview.customerName)
    return {
        title: { absolute: title },
        description: title,
        applicationName: title,
        appleWebApp: {
            capable: true,
            title,
            statusBarStyle: "default",
        },
        openGraph: {
            title,
            description: title,
            siteName: title,
            type: "website",
        },
        twitter: {
            card: "summary_large_image",
            title,
            description: title,
        },
    }
}

export default async function InventoryStoryPage({ params }: PageProps) {
    const { token } = await params
    return <StoryPlayer token={token} />
}

import type { Metadata } from "next"
import { StoryPlayer } from "./story-player"

export const metadata: Metadata = {
    title: "Cars",
    description: "A short set of cars picked for you.",
}

export default async function InventoryStoryPage({
    params,
}: {
    params: Promise<{ token: string }>
}) {
    const { token } = await params
    return <StoryPlayer token={token} />
}

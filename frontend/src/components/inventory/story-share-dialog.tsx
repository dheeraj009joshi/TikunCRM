"use client"

import * as React from "react"
import { Check, Copy, Eye, MessageCircle, Play } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { storyShareCopy, type StoryLanguage } from "@/lib/story-public"
import { InventoryService, type InventoryCar } from "@/services/inventory-service"

function firstLabel(car?: InventoryCar) {
    if (!car) return "—"
    const named = [car.year, car.make].filter(Boolean).join(" ")
    return named || car.title || "—"
}

function mileageLabel(car?: InventoryCar) {
    if (car?.mileage == null) return "—"
    return car.mileage.toLocaleString("en-US")
}

export function StoryShareDialog({
    open,
    onOpenChange,
    url,
    token,
    cars,
    customerName,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    url: string
    token: string
    cars: InventoryCar[]
    customerName: string
}) {
    const [language, setLanguage] = React.useState<StoryLanguage>("es")
    const [copied, setCopied] = React.useState(false)
    const first = cars[0]
    const photo = first?.photos?.[0] || first?.photo || ""
    const message = storyShareCopy(language, customerName)
    const whatsAppText = `*${message.title}*\n${message.description}\n${url}`

    const chooseLanguage = (next: StoryLanguage) => {
        setLanguage(next)
        if (!token) return
        void InventoryService.setShareLanguage(token, next).catch(() => undefined)
    }

    React.useEffect(() => {
        setLanguage("es")
        setCopied(false)
    }, [url])

    React.useEffect(() => {
        if (open) setCopied(false)
    }, [open])

    const copyLink = async () => {
        try {
            await navigator.clipboard.writeText(url)
            setCopied(true)
        } catch {
            setCopied(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[90dvh] gap-0 overflow-y-auto p-0 sm:max-w-2xl">
                <DialogHeader className="space-y-1 border-b px-5 py-4 pr-12 text-left">
                    <DialogTitle>Your story is ready to share</DialogTitle>
                    <DialogDescription>
                        This customer view includes the live vehicle media and public listing details. Pricing notes and internal lead data stay private.
                        {customerName ? ` Picked for ${customerName}.` : ""}
                    </DialogDescription>
                </DialogHeader>
                <div className="grid sm:grid-cols-[200px_1fr]">
                    <div className="flex items-center justify-center border-b bg-muted/40 p-5 sm:border-b-0 sm:border-r">
                        <div className="relative h-[300px] w-[156px] overflow-hidden rounded-2xl border bg-black shadow-sm">
                            {photo ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={photo} alt={first?.title || "Story"} className="h-full w-full object-cover" />
                            ) : (
                                <div className="grid h-full place-items-center text-xs text-white/70">No photo</div>
                            )}
                            <div className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/60 px-2 py-1 text-[10px] font-medium text-white">
                                <Play className="h-2.5 w-2.5 fill-white" />
                                Customer story
                            </div>
                            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black via-black/80 to-transparent px-3 pb-3 pt-12 text-white">
                                <p className="text-sm font-semibold leading-tight">{first?.title || "Your story"}</p>
                                <p className="mt-1 text-[10px] text-white/75">Swipe up for the next vehicle</p>
                            </div>
                        </div>
                    </div>
                    <div className="space-y-4 px-5 py-4">
                        <div className="grid grid-cols-3 gap-2">
                            <Stat label="Vehicles" value={String(cars.length)} />
                            <Stat label="First vehicle" value={firstLabel(first)} />
                            <Stat label="Mileage" value={mileageLabel(first)} />
                        </div>
                        <div className="space-y-2">
                            <Label>Language</Label>
                            <div className="inline-flex rounded-md border bg-background p-0.5">
                                {(["en", "es"] as const).map((item) => (
                                    <button
                                        key={item}
                                        type="button"
                                        className={`h-8 rounded-sm px-3 text-xs font-medium ${language === item ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
                                        onClick={() => chooseLanguage(item)}
                                    >
                                        {item === "en" ? "English" : "Español"}
                                    </button>
                                ))}
                            </div>
                            <div className="rounded-md border bg-muted/40 px-3 py-2">
                                <p className="text-sm font-medium">{message.title}</p>
                                <p className="mt-1 text-sm text-muted-foreground">{message.description}</p>
                            </div>
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="story-share-link">Shareable link</Label>
                            <div className="flex items-center gap-2">
                                <Input id="story-share-link" readOnly value={url} className="min-w-0 flex-1" />
                                <Button type="button" variant="outline" size="icon" onClick={() => void copyLink()} aria-label="Copy link">
                                    {copied ? <Check /> : <Copy />}
                                </Button>
                            </div>
                        </div>
                    </div>
                </div>
                <DialogFooter className="gap-2 border-t bg-muted/30 px-5 py-4 sm:justify-start sm:space-x-0">
                    <Button type="button" onClick={() => void copyLink()}>
                        {copied ? <Check /> : <Copy />}
                        {copied ? "Copied" : "Copy link"}
                    </Button>
                    <Button variant="outline" asChild>
                        <a href={`https://wa.me/?text=${encodeURIComponent(whatsAppText)}`} target="_blank" rel="noreferrer">
                            <MessageCircle />
                            Share to WhatsApp
                        </a>
                    </Button>
                    <Button variant="outline" asChild>
                        <a href={url} target="_blank" rel="noreferrer">
                            <Eye />
                            Open story
                        </a>
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

function Stat({ label, value }: { label: string; value: string }) {
    return (
        <div className="rounded-md border bg-muted/40 px-3 py-2">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="mt-1 truncate text-sm font-semibold">{value}</p>
        </div>
    )
}

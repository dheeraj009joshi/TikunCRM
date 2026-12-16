"use client"

import * as React from "react"
import { Check, Copy, Eye, MessageCircle, Play, X } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import type { InventoryCar } from "@/services/inventory-service"

type ShareLanguage = "en" | "es"

const MESSAGES: Record<ShareLanguage, { title: string; description: string }> = {
    en: {
        title: "Your Vehicle Options",
        description: "We narrowed these down for you. See which one you like best.",
    },
    es: {
        title: "Opciones de vehículos para ti",
        description: "Seleccionamos estas opciones para ti. Dinos cuál te gusta más.",
    },
}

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
    cars,
    customerName,
}: {
    open: boolean
    onOpenChange: (open: boolean) => void
    url: string
    cars: InventoryCar[]
    customerName: string
}) {
    const [language, setLanguage] = React.useState<ShareLanguage>("en")
    const [copied, setCopied] = React.useState(false)
    const first = cars[0]
    const photo = first?.photos?.[0] || first?.photo || ""
    const message = MESSAGES[language]
    const whatsAppText = `*${message.title}*\n${message.description}\n${url}`

    React.useEffect(() => {
        if (!open) return
        setCopied(false)
        setLanguage("en")
    }, [open, url])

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
            <DialogContent
                hideCloseButton
                className="max-h-[92dvh] max-w-3xl gap-0 overflow-y-auto border-white/10 bg-[#0c2233] p-0 text-white sm:rounded-3xl"
            >
                <div className="grid md:grid-cols-[240px_1fr]">
                    <div className="flex items-center justify-center bg-[#091a28] px-6 py-8">
                        <div className="relative h-[390px] w-[210px]">
                            <div className="absolute bottom-3 left-4 right-0 top-6 rounded-[28px] border border-white/10 bg-[#163044]" />
                            <div className="absolute inset-0 overflow-hidden rounded-[30px] border border-white/15 bg-black shadow-2xl">
                                {photo ? (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img src={photo} alt={first?.title || "Story"} className="h-full w-full object-cover" />
                                ) : (
                                    <div className="grid h-full place-items-center text-xs text-white/60">No photo</div>
                                )}
                                <div className="absolute left-3 top-3 inline-flex items-center gap-1 rounded-full bg-black/55 px-2 py-1 text-[10px] font-medium tracking-wide">
                                    <Play className="h-2.5 w-2.5 fill-white" />
                                    Customer story
                                </div>
                                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black via-black/80 to-transparent px-3 pb-4 pt-16">
                                    <p className="text-lg font-semibold leading-tight">{first?.title || "Your story"}</p>
                                    <p className="mt-2 text-[10px] font-medium tracking-[0.14em] text-white/75">Tap and swipe to browse</p>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div className="relative px-6 py-7 sm:px-8">
                        <button
                            type="button"
                            className="absolute right-4 top-4 rounded-md p-1 text-white/70 hover:bg-white/10 hover:text-white"
                            onClick={() => onOpenChange(false)}
                            aria-label="Close"
                        >
                            <X className="h-4 w-4" />
                        </button>
                        <p className="text-xs font-semibold tracking-[0.16em] text-teal-300">Customer-ready reel</p>
                        <DialogTitle className="mt-2 text-3xl font-semibold tracking-tight text-white">Your story is ready to share</DialogTitle>
                        <DialogDescription className="mt-3 max-w-md text-sm leading-relaxed text-slate-300">
                            This customer view includes the live vehicle media and public listing details. Pricing notes and internal lead data stay private.
                            {customerName ? ` Picked for ${customerName}.` : ""}
                        </DialogDescription>
                        <div className="mt-5 grid grid-cols-3 gap-2">
                            <Stat label="Vehicles" value={String(cars.length)} />
                            <Stat label="First vehicle" value={firstLabel(first)} />
                            <Stat label="Mileage" value={mileageLabel(first)} />
                        </div>
                        <div className="mt-5">
                            <p className="text-[11px] font-semibold tracking-[0.14em] text-slate-400">Language</p>
                            <div className="mt-2 inline-flex rounded-full border border-white/10 bg-black/20 p-1">
                                {(["en", "es"] as const).map((item) => (
                                    <button
                                        key={item}
                                        type="button"
                                        className={`h-8 rounded-full px-3 text-xs font-medium ${language === item ? "bg-teal-300 text-slate-950" : "text-slate-300"}`}
                                        onClick={() => setLanguage(item)}
                                    >
                                        {item === "en" ? "English" : "Español"}
                                    </button>
                                ))}
                            </div>
                            <div className="mt-3 rounded-xl border border-white/10 bg-black/20 px-3 py-2">
                                <p className="text-sm font-semibold">{message.title}</p>
                                <p className="mt-1 text-xs leading-relaxed text-slate-300">{message.description}</p>
                            </div>
                        </div>
                        <label className="mt-5 block text-[11px] font-semibold tracking-[0.14em] text-slate-400" htmlFor="story-share-link">
                            Shareable link
                        </label>
                        <div className="mt-2 flex items-center gap-2 rounded-xl border border-white/10 bg-[#081826] px-3">
                            <input id="story-share-link" readOnly value={url} className="h-11 min-w-0 flex-1 bg-transparent text-sm text-slate-200 outline-none" />
                            <button type="button" className="text-teal-300" onClick={() => void copyLink()} aria-label="Copy link">
                                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                            </button>
                        </div>
                        <div className="mt-4 flex flex-wrap gap-2">
                            <button type="button" className="inline-flex h-10 items-center gap-2 rounded-xl bg-teal-300 px-4 text-sm font-semibold text-slate-950" onClick={() => void copyLink()}>
                                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                                {copied ? "Copied" : "Copy link"}
                            </button>
                            <a
                                className="inline-flex h-10 items-center gap-2 rounded-xl border border-teal-300/40 px-4 text-sm font-medium text-teal-200"
                                href={`https://wa.me/?text=${encodeURIComponent(whatsAppText)}`}
                                target="_blank"
                                rel="noreferrer"
                            >
                                <MessageCircle className="h-4 w-4" />
                                Share to WhatsApp
                            </a>
                            <a className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/15 px-4 text-sm font-medium text-white" href={url} target="_blank" rel="noreferrer">
                                <Eye className="h-4 w-4" />
                                Open story
                            </a>
                        </div>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    )
}

function Stat({ label, value }: { label: string; value: string }) {
    return (
        <div className="rounded-xl border border-white/10 bg-[#10293b] px-3 py-2">
            <p className="text-[10px] font-semibold tracking-[0.14em] text-slate-400">{label}</p>
            <p className="mt-1 truncate text-lg font-semibold">{value}</p>
        </div>
    )
}

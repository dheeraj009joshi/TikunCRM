"use client"

import * as React from "react"
import { API_BASE_URL } from "@/lib/api-client"

type StoryCar = {
    id: string
    title: string
    year?: number | null
    make?: string | null
    model?: string | null
    trim?: string | null
    price?: number | null
    base_price?: number | null
    fee_total?: number | null
    payment?: number | null
    mileage?: number | null
    condition?: string | null
    certified?: boolean
    sold?: boolean
    color?: string | null
    interior_color?: string | null
    store?: string | null
    drivetrain?: string | null
    engine?: string | null
    transmission?: string | null
    fuel?: string | null
    mpg_city?: number | null
    mpg_highway?: number | null
    stock_number?: string | null
    features?: string[]
    photos: string[]
    video?: string | null
    reaction?: string | null
}

const REPLIES = [
    { id: "like", label: "I like this" },
    { id: "price_high", label: "Price is high" },
    { id: "pass", label: "Not this one" },
    { id: "visit", label: "I want to see it" },
]

function money(value?: number | null) {
    if (value == null || Number.isNaN(value)) return ""
    return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })
}

function conditionLabel(car: StoryCar) {
    if (car.certified) return "Certified"
    if (car.condition === "new") return "New"
    if (car.condition === "used") return "Used"
    return ""
}

export function StoryPlayer({ token }: { token: string }) {
    const [cars, setCars] = React.useState<StoryCar[] | null>(null)
    const [missing, setMissing] = React.useState(false)
    const [index, setIndex] = React.useState(0)
    const [frame, setFrame] = React.useState(0)
    const [details, setDetails] = React.useState(false)
    const [saving, setSaving] = React.useState(false)

    React.useEffect(() => {
        let cancelled = false
        fetch(`${API_BASE_URL}/public/inventory-shares/${token}`)
            .then(async (res) => {
                if (!res.ok) throw new Error("missing")
                return res.json() as Promise<{ cars: StoryCar[] }>
            })
            .then((payload) => {
                if (!cancelled) setCars(payload.cars || [])
            })
            .catch(() => {
                if (!cancelled) setMissing(true)
            })
        return () => {
            cancelled = true
        }
    }, [token])

    const car = cars?.[index]
    const frames = car ? [...car.photos, ...(car.video ? [car.video] : [])] : []
    const frameCount = Math.max(frames.length, 1)
    const showingVideo = Boolean(car?.video && frame === car.photos.length && car.photos.length >= 0 && frames[frame] === car.video)

    React.useEffect(() => {
        if (!car || details || showingVideo || car.photos.length < 2) return
        const handle = window.setTimeout(() => {
            setFrame((current) => (current + 1) % car.photos.length)
        }, 4500)
        return () => window.clearTimeout(handle)
    }, [car, details, frame, showingVideo])

    const goCar = (next: number) => {
        if (!cars?.length) return
        const wrapped = (next + cars.length) % cars.length
        setIndex(wrapped)
        setFrame(0)
        setDetails(false)
    }

    const goFrame = (next: number) => {
        if (!frames.length) return
        setFrame((next + frames.length) % frames.length)
    }

    const reply = async (reaction: string) => {
        if (!car || saving) return
        setSaving(true)
        setCars((current) => current?.map((item) => item.id === car.id ? { ...item, reaction } : item) || null)
        try {
            const res = await fetch(`${API_BASE_URL}/public/inventory-shares/${token}/react`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ vehicle_id: car.id, reaction }),
            })
            if (!res.ok) throw new Error("save")
        } catch {
            setCars((current) => current?.map((item) => item.id === car.id ? { ...item, reaction: car.reaction } : item) || null)
        } finally {
            setSaving(false)
        }
    }

    if (missing) {
        return <main className="grid min-h-dvh place-items-center bg-black px-6 text-center text-white">This story is no longer available.</main>
    }
    if (!cars) {
        return <main className="grid min-h-dvh place-items-center bg-black text-white">Loading</main>
    }
    if (!car) {
        return <main className="grid min-h-dvh place-items-center bg-black px-6 text-center text-white">No cars are in this story.</main>
    }

    const facts = [
        conditionLabel(car),
        car.mileage != null ? `${car.mileage.toLocaleString("en-US")} mi` : "",
        car.color || "",
        car.store || "",
    ].filter(Boolean)

    const extra = [
        car.base_price != null && car.fee_total != null ? `${money(car.base_price)} + ${money(car.fee_total)} fees` : "",
        car.drivetrain,
        car.engine,
        car.transmission,
        car.fuel,
        car.mpg_city || car.mpg_highway ? `${car.mpg_city ?? "–"} city / ${car.mpg_highway ?? "–"} hwy` : "",
        car.interior_color ? `Interior ${car.interior_color}` : "",
        car.stock_number ? `Stock ${car.stock_number}` : "",
    ].filter(Boolean) as string[]

    return (
        <main className="mx-auto flex h-dvh max-w-md flex-col bg-black text-white">
            <div className="flex gap-1 px-3 pb-2 pt-3">
                {cars.map((item, carIndex) => (
                    <span key={item.id} className="h-1 flex-1 overflow-hidden rounded-full bg-white/30">
                        <span
                            className="block h-full bg-white"
                            style={{ width: carIndex < index ? "100%" : carIndex > index ? "0%" : `${((frame + 1) / frameCount) * 100}%` }}
                        />
                    </span>
                ))}
            </div>
            <div className="relative min-h-0 flex-1">
                {showingVideo && car.video ? (
                    <video src={car.video} className="h-full w-full bg-black object-contain" controls playsInline />
                ) : frames[frame] && !showingVideo ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={frames[frame]} alt={car.title} className="h-full w-full object-cover" />
                ) : (
                    <div className="grid h-full place-items-center text-sm text-white/70">No photo</div>
                )}
                {car.sold && (
                    <p className="absolute left-4 top-4 rounded bg-white px-2 py-1 text-xs font-semibold uppercase tracking-wide text-black">Sold</p>
                )}
                <button type="button" className="absolute inset-y-0 left-0 w-1/3" aria-label="Previous photo" onClick={() => goFrame(frame - 1)} />
                <button type="button" className="absolute inset-y-0 right-0 w-1/3" aria-label="Next photo" onClick={() => goFrame(frame + 1)} />
                <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black via-black/80 to-transparent px-4 pb-3 pt-16">
                    <h1 className="text-xl font-semibold leading-tight">{car.title}</h1>
                    <p className="mt-1 text-sm text-white/80">{facts.join(" · ")}</p>
                    <p className="mt-2 text-2xl font-semibold">{money(car.price) || "Call for price"}</p>
                    {car.payment ? <p className="text-sm text-white/80">{money(car.payment)} / mo</p> : null}
                </div>
            </div>
            {details && (
                <div className="max-h-40 space-y-1 overflow-y-auto border-t border-white/10 px-4 py-3 text-sm text-white/85">
                    {extra.length ? extra.map((line) => <p key={line}>{line}</p>) : <p>No more saved details.</p>}
                    {car.features?.length ? <p>{car.features.join(" · ")}</p> : null}
                </div>
            )}
            <div className="space-y-2 px-3 pb-4 pt-2">
                <div className="flex gap-2">
                    <button type="button" className="h-10 flex-1 rounded-full border border-white/30 text-sm" onClick={() => setDetails((open) => !open)}>
                        {details ? "Hide details" : "Details"}
                    </button>
                    <button type="button" className="h-10 flex-1 rounded-full bg-white text-sm font-medium text-black" onClick={() => goCar(index + 1)}>
                        Next car
                    </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                    {REPLIES.map((item) => (
                        <button
                            key={item.id}
                            type="button"
                            disabled={saving}
                            onClick={() => reply(item.id)}
                            className={`h-10 rounded-full text-xs ${car.reaction === item.id ? "bg-white text-black" : "border border-white/30"}`}
                        >
                            {item.label}
                        </button>
                    ))}
                </div>
            </div>
        </main>
    )
}

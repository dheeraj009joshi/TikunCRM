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

const PHOTO_MS = 5000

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

function playableVideo(url?: string | null) {
    if (!url) return ""
    const path = url.split("?")[0].toLowerCase()
    return /\.(mp4|webm|mov|m4v|m3u8)$/.test(path) ? url : ""
}

function frameCount(car: StoryCar) {
    return Math.max(car.photos.length + (playableVideo(car.video) ? 1 : 0), 1)
}

function preloadPhoto(url: string) {
    const img = new Image()
    img.decoding = "async"
    img.src = url
    const done = img.decode ? img.decode() : new Promise<void>((resolve) => {
        img.onload = () => resolve()
        img.onerror = () => resolve()
    })
    return done.then(() => undefined, () => undefined)
}

export function StoryPlayer({ token }: { token: string }) {
    const [cars, setCars] = React.useState<StoryCar[] | null>(null)
    const [missing, setMissing] = React.useState(false)
    const [index, setIndex] = React.useState(0)
    const [frame, setFrame] = React.useState(0)
    const [paused, setPaused] = React.useState(false)
    const [videoRatio, setVideoRatio] = React.useState(0)
    const [ended, setEnded] = React.useState(false)
    const carsRef = React.useRef(cars)
    const indexRef = React.useRef(index)
    const frameRef = React.useRef(frame)
    const pausedRef = React.useRef(false)
    const holdTimer = React.useRef<number | null>(null)
    const swipe = React.useRef<{ x: number; y: number } | null>(null)
    const videoRef = React.useRef<HTMLVideoElement>(null)
    const segmentGen = React.useRef(0)
    carsRef.current = cars
    indexRef.current = index
    frameRef.current = frame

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

    React.useEffect(() => {
        if (!cars?.length) return
        const urls = [...new Set(cars.flatMap((item) => item.photos))]
        urls.forEach((url) => {
            void preloadPhoto(url)
        })
    }, [cars])

    const car = cars?.[index]
    const videoUrl = playableVideo(car?.video)
    const frames = car ? [...car.photos, ...(videoUrl ? [videoUrl] : [])] : []
    const count = car ? frameCount(car) : 1
    const showingVideo = Boolean(videoUrl && frames[frame] === videoUrl)
    const currentPhoto = showingVideo ? "" : frames[frame] || ""
    const allPhotos = cars ? [...new Set(cars.flatMap((item) => item.photos))] : []

    const advance = React.useCallback((direction: 1 | -1) => {
        segmentGen.current += 1
        const list = carsRef.current
        if (!list?.length) return
        const currentIndex = indexRef.current
        const current = list[currentIndex]
        if (!current) return
        const currentFrame = frameRef.current
        const total = frameCount(current)
        const nextFrame = currentFrame + direction
        if (nextFrame >= 0 && nextFrame < total) {
            setFrame(nextFrame)
            setVideoRatio(0)
            return
        }
        const nextIndex = currentIndex + direction
        if (nextIndex >= list.length) {
            setEnded(true)
            return
        }
        if (nextIndex < 0) return
        setEnded(false)
        const landing = direction < 0 ? frameCount(list[nextIndex]) - 1 : 0
        setIndex(nextIndex)
        setFrame(landing)
        setVideoRatio(0)
    }, [])

    React.useEffect(() => {
        if (!cars?.length || paused || ended || showingVideo) return
        const gen = segmentGen.current
        const handle = window.setTimeout(() => {
            if (segmentGen.current !== gen) return
            advance(1)
        }, PHOTO_MS)
        return () => window.clearTimeout(handle)
    }, [advance, cars, ended, frame, index, paused, showingVideo])

    React.useEffect(() => {
        const node = videoRef.current
        if (!node) return
        if (paused) node.pause()
        else node.play().catch(() => undefined)
    }, [paused, frame, index, showingVideo])

    const skipCar = React.useCallback((direction: 1 | -1) => {
        segmentGen.current += 1
        const list = carsRef.current
        if (!list?.length) return
        const nextIndex = indexRef.current + direction
        if (nextIndex >= list.length) {
            setEnded(true)
            return
        }
        if (nextIndex < 0) return
        setEnded(false)
        setIndex(nextIndex)
        setFrame(direction < 0 ? Math.max(frameCount(list[nextIndex]) - 1, 0) : 0)
        setVideoRatio(0)
    }, [])

    const pressStart = (event: React.PointerEvent<HTMLDivElement>) => {
        swipe.current = { x: event.clientX, y: event.clientY }
        if (event.currentTarget.setPointerCapture) {
            event.currentTarget.setPointerCapture(event.pointerId)
        }
        if (holdTimer.current) window.clearTimeout(holdTimer.current)
        holdTimer.current = window.setTimeout(() => {
            pausedRef.current = true
            setPaused(true)
        }, 180)
    }

    const pressMove = (event: React.PointerEvent<HTMLDivElement>) => {
        const start = swipe.current
        if (!start) return
        if (Math.abs(event.clientX - start.x) > 12 || Math.abs(event.clientY - start.y) > 12) {
            if (holdTimer.current) window.clearTimeout(holdTimer.current)
        }
    }

    const pressEnd = (event: React.PointerEvent<HTMLDivElement>) => {
        if (holdTimer.current) window.clearTimeout(holdTimer.current)
        const start = swipe.current
        swipe.current = null
        if (pausedRef.current) {
            pausedRef.current = false
            setPaused(false)
            return
        }
        if (start) {
            const dx = event.clientX - start.x
            const dy = event.clientY - start.y
            if (dy > 56 && dy > Math.abs(dx)) {
                skipCar(1)
                return
            }
        }
        const rect = event.currentTarget.getBoundingClientRect()
        const leftSide = event.clientX - rect.left < rect.width / 3
        advance(leftSide ? -1 : 1)
    }

    if (missing) {
        return <main className="grid min-h-dvh place-items-center bg-black px-6 text-center text-white">This story is no longer available.</main>
    }
    if (!cars) {
        return <main className="grid min-h-dvh place-items-center bg-black text-white">Loading</main>
    }
    if (!car || ended) {
        if (ended && cars?.length) {
            return (
                <main
                    className="mx-auto grid h-dvh max-w-md place-items-center bg-black px-6 text-center text-white"
                    onPointerUp={(event) => {
                        const rect = event.currentTarget.getBoundingClientRect()
                        if (event.clientX - rect.left < rect.width / 3) {
                            segmentGen.current += 1
                            const last = cars[cars.length - 1]
                            setEnded(false)
                            setIndex(cars.length - 1)
                            setFrame(Math.max(frameCount(last) - 1, 0))
                        }
                    }}
                >
                    <div>
                        <p className="text-2xl font-semibold">That&apos;s the end</p>
                        <p className="mt-2 text-sm text-white/70">{cars.length === 1 ? "1 car" : `${cars.length} cars`}</p>
                    </div>
                </main>
            )
        }
        return <main className="grid min-h-dvh place-items-center bg-black px-6 text-center text-white">No cars are in this story.</main>
    }

    const facts = [
        conditionLabel(car),
        car.mileage != null ? `${car.mileage.toLocaleString("en-US")} mi` : "",
        car.color || "",
        car.store || "",
    ].filter(Boolean)

    return (
        <main className="mx-auto flex h-dvh max-w-md flex-col bg-black text-white">
            <style>{`@keyframes story-fill{from{width:0%}to{width:100%}}`}</style>
            {allPhotos.map((url) => (
                <link key={url} rel="preload" as="image" href={url} />
            ))}
            <div className="flex items-center gap-2.5 px-3 pb-2 pt-3">
                <div className="flex min-w-0 flex-1 gap-1">
                {Array.from({ length: count }, (_, segment) => (
                    <span key={segment} className="h-0.5 flex-1 overflow-hidden rounded-full bg-white/30">
                        {segment < frame ? (
                            <span className="block h-full w-full bg-white" />
                        ) : segment > frame ? (
                            <span className="block h-full w-0 bg-white" />
                        ) : showingVideo ? (
                            <span className="block h-full bg-white" style={{ width: `${Math.min(videoRatio, 1) * 100}%` }} />
                        ) : (
                            <span
                                key={`${index}-${frame}`}
                                className="block h-full bg-white"
                                style={{
                                    animation: `story-fill ${PHOTO_MS}ms linear forwards`,
                                    animationPlayState: paused ? "paused" : "running",
                                }}
                            />
                        )}
                    </span>
                ))}
                </div>
                <p className="shrink-0 text-sm font-semibold tabular-nums leading-none text-white">
                    {index + 1}/{cars.length}
                </p>
            </div>
            <div
                className="relative min-h-0 flex-1 touch-none"
                onPointerDown={pressStart}
                onPointerMove={pressMove}
                onPointerUp={pressEnd}
                onPointerCancel={() => {
                    swipe.current = null
                    if (holdTimer.current) window.clearTimeout(holdTimer.current)
                    if (pausedRef.current) {
                        pausedRef.current = false
                        setPaused(false)
                    }
                }}
            >
                {allPhotos.map((url) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                        key={url}
                        src={url}
                        alt={url === currentPhoto ? car.title : ""}
                        className={`pointer-events-none absolute inset-0 h-full w-full bg-black object-contain ${url === currentPhoto && !showingVideo ? "opacity-100" : "opacity-0"}`}
                        onError={() => {
                            if (url === currentPhoto) advance(1)
                        }}
                    />
                ))}
                {showingVideo && videoUrl ? (
                    <video
                        ref={videoRef}
                        src={videoUrl}
                        className="absolute inset-0 h-full w-full bg-black object-contain"
                        autoPlay
                        muted
                        playsInline
                        preload="auto"
                        onTimeUpdate={(event) => {
                            const node = event.currentTarget
                            if (!node.duration) return
                            setVideoRatio(node.currentTime / node.duration)
                        }}
                        onEnded={() => advance(1)}
                        onError={() => advance(1)}
                    />
                ) : null}
                {!showingVideo && !frames[frame] ? (
                    <div className="grid h-full place-items-center text-sm text-white/70">No photo</div>
                ) : null}
                {car.sold && (
                    <p className="absolute left-4 top-4 rounded bg-white px-2 py-1 text-xs font-semibold uppercase tracking-wide text-black">Sold</p>
                )}
                <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black via-black/70 to-transparent px-4 pb-6 pt-24">
                    <h1 className="text-xl font-semibold leading-tight">{car.title}</h1>
                    <p className="mt-1 text-sm text-white/80">{facts.join(" · ")}</p>
                    <p className="mt-2 text-2xl font-semibold">{money(car.price) || "Call for price"}</p>
                    {car.payment ? <p className="text-sm text-white/80">{money(car.payment)} / mo</p> : null}
                </div>
            </div>
        </main>
    )
}

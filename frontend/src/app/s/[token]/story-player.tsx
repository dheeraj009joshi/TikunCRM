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
    const [hint, setHint] = React.useState(true)
    const [slideHeight, setSlideHeight] = React.useState(0)
    const carsRef = React.useRef(cars)
    const indexRef = React.useRef(index)
    const frameRef = React.useRef(frame)
    const pausedRef = React.useRef(false)
    const holdTimer = React.useRef<number | null>(null)
    const scrollerRef = React.useRef<HTMLDivElement>(null)
    const segmentGen = React.useRef(0)
    const gesture = React.useRef({ x: 0, y: 0, moved: false, held: false })
    carsRef.current = cars
    indexRef.current = index
    frameRef.current = frame

    React.useEffect(() => {
        const previous = document.body.style.overflow
        document.body.style.overflow = "hidden"
        return () => {
            document.body.style.overflow = previous
        }
    }, [])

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

    React.useEffect(() => {
        const node = scrollerRef.current
        if (!node || !cars?.length) return
        const apply = () => setSlideHeight(node.clientHeight)
        apply()
        const observer = new ResizeObserver(apply)
        observer.observe(node)
        return () => observer.disconnect()
    }, [cars])

    const clearHold = React.useCallback(() => {
        if (holdTimer.current) window.clearTimeout(holdTimer.current)
        holdTimer.current = null
    }, [])

    const scrollToIndex = React.useCallback((next: number) => {
        const list = carsRef.current
        const node = scrollerRef.current
        if (!list || !node || !node.clientHeight) return
        const clamped = Math.max(0, Math.min(list.length, next))
        segmentGen.current += 1
        node.scrollTo({ top: clamped * node.clientHeight, behavior: "smooth" })
    }, [])

    const advance = React.useCallback((direction: 1 | -1) => {
        const list = carsRef.current
        if (!list?.length) return
        const currentIndex = indexRef.current
        if (currentIndex >= list.length) {
            if (direction < 0) scrollToIndex(list.length - 1)
            return
        }
        const current = list[currentIndex]
        if (!current) return
        const total = frameCount(current)
        const nextFrame = frameRef.current + direction
        if (nextFrame >= 0 && nextFrame < total) {
            segmentGen.current += 1
            setFrame(nextFrame)
            setVideoRatio(0)
            return
        }
        scrollToIndex(currentIndex + direction)
    }, [scrollToIndex])

    const car = cars && index < cars.length ? cars[index] : null
    const videoUrl = playableVideo(car?.video)
    const frames = car ? [...car.photos, ...(videoUrl ? [videoUrl] : [])] : []
    const count = car ? frameCount(car) : 1
    const showingVideo = Boolean(videoUrl && frames[frame] === videoUrl)
    const allPhotos = cars ? [...new Set(cars.flatMap((item) => item.photos))] : []

    React.useEffect(() => {
        if (!cars?.length || paused || !car || showingVideo) return
        const gen = segmentGen.current
        const handle = window.setTimeout(() => {
            if (segmentGen.current !== gen) return
            advance(1)
        }, PHOTO_MS)
        return () => window.clearTimeout(handle)
    }, [advance, car, cars, frame, index, paused, showingVideo])

    React.useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "ArrowDown") {
                event.preventDefault()
                scrollToIndex(indexRef.current + 1)
            } else if (event.key === "ArrowUp") {
                event.preventDefault()
                scrollToIndex(indexRef.current - 1)
            } else if (event.key === "ArrowRight") {
                advance(1)
            } else if (event.key === "ArrowLeft") {
                advance(-1)
            }
        }
        window.addEventListener("keydown", onKey)
        return () => window.removeEventListener("keydown", onKey)
    }, [advance, scrollToIndex])

    const onScroll = () => {
        gesture.current.moved = true
        setHint(false)
        clearHold()
        const node = scrollerRef.current
        const list = carsRef.current
        if (!node?.clientHeight || !list) return
        const next = Math.round(node.scrollTop / node.clientHeight)
        const clamped = Math.max(0, Math.min(list.length, next))
        if (clamped === indexRef.current) return
        segmentGen.current += 1
        setFrame(0)
        setVideoRatio(0)
        setIndex(clamped)
    }

    const pressStart = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return
        gesture.current = { x: event.clientX, y: event.clientY, moved: false, held: false }
        clearHold()
        holdTimer.current = window.setTimeout(() => {
            gesture.current.held = true
            pausedRef.current = true
            setPaused(true)
        }, 180)
    }

    const pressMove = (event: React.PointerEvent<HTMLDivElement>) => {
        const dx = event.clientX - gesture.current.x
        const dy = event.clientY - gesture.current.y
        if (Math.hypot(dx, dy) <= 8) return
        gesture.current.moved = true
        clearHold()
        if (pausedRef.current) {
            pausedRef.current = false
            setPaused(false)
        }
    }

    const pressEnd = (event: React.PointerEvent<HTMLDivElement>) => {
        clearHold()
        const dx = event.clientX - gesture.current.x
        const dy = event.clientY - gesture.current.y
        if (Math.hypot(dx, dy) > 8) gesture.current.moved = true
        if (!gesture.current.held) return
        gesture.current.held = false
        gesture.current.moved = true
        pausedRef.current = false
        setPaused(false)
    }

    const tap = (event: React.MouseEvent<HTMLElement>) => {
        if (gesture.current.moved) return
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
    if (!cars.length) {
        return <main className="grid min-h-dvh place-items-center bg-black px-6 text-center text-white">No cars are in this story.</main>
    }

    return (
        <main className="fixed inset-0 bg-black text-white">
            <style>{`@keyframes story-fill{from{width:0%}to{width:100%}}`}</style>
            {allPhotos.map((url) => (
                <link key={url} rel="preload" as="image" href={url} />
            ))}
            <div className="relative mx-auto h-full max-w-md">
                <div
                    ref={scrollerRef}
                    className="h-full snap-y snap-mandatory overflow-y-auto overscroll-y-contain touch-pan-y select-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                    onScroll={onScroll}
                    onPointerDown={pressStart}
                    onPointerMove={pressMove}
                    onPointerUp={pressEnd}
                    onPointerCancel={pressEnd}
                >
                    {cars.map((item, itemIndex) => (
                        <section
                            key={item.id}
                            className="relative w-full shrink-0 snap-start snap-always"
                            style={{ height: slideHeight || "100%" }}
                            onClick={tap}
                        >
                            <ReelMedia
                                car={item}
                                active={itemIndex === index}
                                frame={itemIndex === index ? frame : 0}
                                paused={paused}
                                showHint={hint && itemIndex === 0 && cars.length > 1}
                                onVideoRatio={setVideoRatio}
                                onFinished={() => advance(1)}
                            />
                        </section>
                    ))}
                    <section
                        className="grid w-full shrink-0 snap-start snap-always place-items-center px-6 text-center"
                        style={{ height: slideHeight || "100%" }}
                        onClick={tap}
                    >
                        <div>
                            <p className="text-2xl font-semibold">That&apos;s the end</p>
                            <p className="mt-2 text-sm text-white/70">{cars.length === 1 ? "1 car" : `${cars.length} cars`}</p>
                            <p className="mt-4 text-xs text-white/50">Swipe down to go back</p>
                        </div>
                    </section>
                </div>
                {car ? (
                    <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center gap-2.5 px-3 pb-2 pt-3">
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
                ) : null}
            </div>
        </main>
    )
}

function ReelMedia({
    car,
    active,
    frame,
    paused,
    showHint,
    onVideoRatio,
    onFinished,
}: {
    car: StoryCar
    active: boolean
    frame: number
    paused: boolean
    showHint: boolean
    onVideoRatio: (ratio: number) => void
    onFinished: () => void
}) {
    const videoRef = React.useRef<HTMLVideoElement>(null)
    const videoUrl = playableVideo(car.video)
    const frames = [...car.photos, ...(videoUrl ? [videoUrl] : [])]
    const safeFrame = active ? frame : 0
    const showingVideo = Boolean(active && videoUrl && frames[safeFrame] === videoUrl)
    const currentPhoto = showingVideo ? "" : frames[safeFrame] || ""
    const photos = active ? car.photos : car.photos.slice(0, 1)

    React.useEffect(() => {
        const node = videoRef.current
        if (!node || !showingVideo) return
        if (paused) node.pause()
        else void node.play().catch(() => undefined)
    }, [paused, showingVideo])

    const facts = [
        conditionLabel(car),
        car.mileage != null ? `${car.mileage.toLocaleString("en-US")} mi` : "",
        car.color || "",
        car.store || "",
    ].filter(Boolean)

    return (
        <div className="relative h-full w-full">
            {photos.map((url, photoIndex) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                    key={`${url}-${photoIndex}`}
                    src={url}
                    alt={url === currentPhoto ? car.title : ""}
                    draggable={false}
                    className={`pointer-events-none absolute inset-0 h-full w-full bg-black object-contain ${url === currentPhoto && !showingVideo ? "opacity-100" : "opacity-0"}`}
                    onError={() => {
                        if (active && url === currentPhoto) onFinished()
                    }}
                />
            ))}
            {showingVideo && videoUrl ? (
                <video
                    ref={videoRef}
                    src={videoUrl}
                    className="pointer-events-none absolute inset-0 h-full w-full bg-black object-contain"
                    autoPlay
                    muted
                    playsInline
                    preload="auto"
                    onTimeUpdate={(event) => {
                        const node = event.currentTarget
                        if (!node.duration) return
                        onVideoRatio(node.currentTime / node.duration)
                    }}
                    onEnded={onFinished}
                    onError={onFinished}
                />
            ) : null}
            {!showingVideo && !currentPhoto ? (
                <div className="grid h-full place-items-center text-sm text-white/70">No photo</div>
            ) : null}
            {car.sold ? (
                <p className="absolute left-4 top-10 rounded bg-white px-2 py-1 text-xs font-semibold uppercase tracking-wide text-black">Sold</p>
            ) : null}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black via-black/70 to-transparent px-4 pb-6 pt-24">
                <h1 className="text-xl font-semibold leading-tight">{car.title}</h1>
                <p className="mt-1 text-sm text-white/80">{facts.join(" · ")}</p>
                <p className="mt-2 text-2xl font-semibold">{money(car.price) || "Call for price"}</p>
                {car.payment ? <p className="text-sm text-white/80">{money(car.payment)} / mo</p> : null}
                {showHint ? <p className="mt-3 text-xs font-medium tracking-wide text-white/70">Swipe up for the next vehicle</p> : null}
            </div>
        </div>
    )
}

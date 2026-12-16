"use client"

import * as React from "react"
import { createPortal } from "react-dom"
import { Check, ChevronLeft, ChevronRight, LayoutGrid, Link2, List, Loader2, Search, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { StoryShareDialog } from "@/components/inventory/story-share-dialog"
import { useLeadDetailDialog } from "@/components/leads/lead-detail-dialog"
import { CustomerService, type Customer } from "@/services/customer-service"
import { InventoryService, type InventoryCar, type InventorySearch } from "@/services/inventory-service"

const PAGE_SIZE = 24
const MINUTE_OPTIONS = [15, 30, 45, 60, 90]
const BODIES = [
    { id: "", label: "Any body" },
    { id: "suv", label: "SUV" },
    { id: "truck", label: "Truck" },
    { id: "sedan", label: "Car" },
    { id: "van", label: "Van" },
]
const CONDITIONS = [
    { id: "", label: "Any" },
    { id: "new", label: "New" },
    { id: "used", label: "Used" },
    { id: "cpo", label: "Certified" },
]

const EMPTY: InventorySearch = {
    total: 0,
    any_count: 0,
    store_count: 0,
    items: [],
    body_counts: {},
    condition_counts: {},
    makes: [],
    stores: [],
    suggestions: [],
    drive_status: "none",
}

function money(value?: number | null) {
    if (value == null || Number.isNaN(value)) return ""
    return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })
}

function miles(value?: number | null) {
    if (value == null) return ""
    return `${value.toLocaleString("en-US")} mi`
}

function when(value?: string | null) {
    if (!value) return ""
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return ""
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric" })
}

function numberOrUndefined(value: string) {
    if (!value) return undefined
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
}

export default function InventoryPage() {
    const [zip, setZip] = React.useState("")
    const [maxMinutes, setMaxMinutes] = React.useState(45)
    const [downPayment, setDownPayment] = React.useState("")
    const [credit, setCredit] = React.useState("")
    const [body, setBody] = React.useState("")
    const [condition, setCondition] = React.useState("")
    const [make, setMake] = React.useState("")
    const [priceMin, setPriceMin] = React.useState("")
    const [priceMax, setPriceMax] = React.useState("")
    const [yearMin, setYearMin] = React.useState("")
    const [yearMax, setYearMax] = React.useState("")
    const [mileMin, setMileMin] = React.useState("")
    const [mileMax, setMileMax] = React.useState("")
    const [storeId, setStoreId] = React.useState("")
    const [chips, setChips] = React.useState<string[]>([])
    const [chipDraft, setChipDraft] = React.useState("")
    const [sort, setSort] = React.useState("nearest")
    const [grid, setGrid] = React.useState(true)
    const [customerQuery, setCustomerQuery] = React.useState("")
    const [customers, setCustomers] = React.useState<Customer[]>([])
    const [customerName, setCustomerName] = React.useState("")
    const [customerId, setCustomerId] = React.useState("")
    const [sharePath, setSharePath] = React.useState("")
    const [shareToken, setShareToken] = React.useState("")
    const [shareOpen, setShareOpen] = React.useState(false)
    const [sharing, setSharing] = React.useState(false)
    const [shareError, setShareError] = React.useState("")
    const [data, setData] = React.useState<InventorySearch | null>(null)
    const [loading, setLoading] = React.useState(true)
    const [loadingMore, setLoadingMore] = React.useState(false)
    const [picked, setPicked] = React.useState<InventoryCar[]>([])
    const requestId = React.useRef(0)
    const { openLead } = useLeadDetailDialog()

    const zipDigits = zip.replace(/\D/g, "").slice(0, 5)
    const modelQuery = [...chips, chipDraft.trim()].filter(Boolean).join("|")

    const filters = React.useMemo(
        () => ({
            postal_code: zipDigits.length === 5 ? zipDigits : undefined,
            max_minutes: zipDigits.length === 5 ? maxMinutes : undefined,
            body: body || undefined,
            condition: condition || undefined,
            make: make || undefined,
            price_min: numberOrUndefined(priceMin),
            price_max: numberOrUndefined(priceMax),
            year_min: numberOrUndefined(yearMin),
            year_max: numberOrUndefined(yearMax),
            mileage_min: numberOrUndefined(mileMin),
            mileage_max: numberOrUndefined(mileMax),
            store_id: storeId || undefined,
            q: modelQuery || undefined,
            sort,
        }),
        [zipDigits, maxMinutes, body, condition, make, priceMin, priceMax, yearMin, yearMax, mileMin, mileMax, storeId, modelQuery, sort],
    )

    const load = React.useCallback(async (offset: number, append: boolean) => {
        const id = ++requestId.current
        if (append) setLoadingMore(true)
        else setLoading(true)
        try {
            const next = await InventoryService.search({ ...filters, limit: PAGE_SIZE, offset })
            if (id !== requestId.current) return
            setData((current) => (
                append && current
                    ? { ...next, items: [...current.items, ...next.items] }
                    : next
            ))
        } catch {
            if (id !== requestId.current) return
            if (!append) setData(EMPTY)
        } finally {
            if (id === requestId.current) {
                setLoading(false)
                setLoadingMore(false)
            }
        }
    }, [filters])

    React.useEffect(() => {
        const handle = window.setTimeout(() => {
            load(0, false)
        }, 350)
        return () => window.clearTimeout(handle)
    }, [load])

    React.useEffect(() => {
        const text = customerQuery.trim()
        if (text.length < 2) {
            setCustomers([])
            return
        }
        const handle = window.setTimeout(() => {
            CustomerService.list({ search: text, page: 1, page_size: 6 })
                .then((res) => setCustomers(res.items || []))
                .catch(() => setCustomers([]))
        }, 250)
        return () => window.clearTimeout(handle)
    }, [customerQuery])

    const clear = () => {
        setZip("")
        setMaxMinutes(45)
        setDownPayment("")
        setCredit("")
        setBody("")
        setCondition("")
        setMake("")
        setPriceMin("")
        setPriceMax("")
        setYearMin("")
        setYearMax("")
        setMileMin("")
        setMileMax("")
        setStoreId("")
        setChips([])
        setChipDraft("")
        setCustomerQuery("")
        setCustomerName("")
        setCustomerId("")
        setSharePath("")
        setShareError("")
        setPicked([])
    }

    const chooseCustomer = (customer: Customer) => {
        const name = customer.full_name || [customer.first_name, customer.last_name].filter(Boolean).join(" ")
        setCustomerName(name)
        setCustomerId(customer.id)
        setCustomerQuery("")
        setCustomers([])
        if (customer.postal_code) setZip(customer.postal_code.replace(/\D/g, "").slice(0, 5))
        if (customer.credit_score) setCredit(String(customer.credit_score))
    }

    const openCustomerLead = async (customer: Customer) => {
        chooseCustomer(customer)
        try {
            const leads = await CustomerService.getLeads(customer.id)
            const lead = leads.items?.find((item) => item.is_active) || leads.items?.[0]
            if (lead?.id) openLead(String(lead.id))
        } catch {
            // The customer is still selected for the story when the lead cannot be opened.
        }
    }

    const remember = (values: string[]) => {
        setChips((current) => {
            const seen = new Set(current.map((chip) => chip.toLowerCase()))
            const next = [...current]
            values.forEach((value) => {
                const text = value.trim()
                if (!text || seen.has(text.toLowerCase())) return
                seen.add(text.toLowerCase())
                next.push(text)
            })
            return next
        })
        setChipDraft("")
    }

    const addChip = () => {
        remember(chipDraft.split(/[\s,|/]+/))
    }

    const addNamed = (value: string) => {
        const typed = chipDraft.split(/[\s,|/]+/).map((part) => part.trim()).filter(Boolean)
        remember([...typed.slice(0, -1), value])
    }

    const suggestions = (data?.suggestions || []).filter(
        (item) => item.value && !chips.some((chip) => chip.toLowerCase() === item.value.toLowerCase()),
    )

    const shareStory = async () => {
        if (!picked.length || sharing) return
        setSharing(true)
        setShareError("")
        try {
            const created = await InventoryService.share(picked.map((car) => car.id), customerId || undefined, "es")
            const url = `${window.location.origin}${created.path}`
            setShareToken(created.token)
            setSharePath(url)
            setShareOpen(true)
        } catch {
            setShareError("Could not create the story link.")
        } finally {
            setSharing(false)
        }
    }

    const togglePick = (car: InventoryCar) => {
        setPicked((current) => {
            if (current.some((item) => item.id === car.id)) return current.filter((item) => item.id !== car.id)
            if (current.length >= 10) return current
            return [...current, car]
        })
    }

    const bodyCount = (id: string) => {
        if (!id) return data?.any_count ?? 0
        return data?.body_counts?.[id] ?? 0
    }

    const conditionCount = (id: string) => {
        const counts = data?.condition_counts || {}
        if (!id) return Object.values(counts).reduce((sum, count) => sum + count, 0)
        return counts[id] ?? 0
    }

    const makeCount = (data?.makes || []).reduce((sum, item) => sum + item.count, 0)

    const shown = data?.items.length ?? 0
    const total = data?.total ?? 0
    const selectedStoreMissing = Boolean(storeId && data && !data.stores.some((store) => store.id === storeId))

    return (
        <div className="flex h-[calc(100dvh-10rem)] flex-col overflow-hidden md:h-[calc(100dvh-7rem)]">
            <div className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3">
                <div>
                    <h1 className="text-lg font-semibold">Inventory</h1>
                    <p className="text-sm text-muted-foreground">
                        {data ? `${total} match${total === 1 ? "" : "es"}` : "Cars"}
                        {shown > 0 && shown < total ? ` · showing ${shown}` : ""}
                        {customerName ? ` for ${customerName}` : ""}
                        {downPayment ? ` · $${Number(downPayment).toLocaleString()} down` : ""}
                        {credit ? ` · credit ${credit}` : ""}
                    </p>
                </div>
                {picked.length > 0 && (
                    <div className="flex items-center gap-2">
                        <p className="text-sm font-medium">{picked.length} of 10 picked</p>
                        <Button type="button" size="sm" onClick={shareStory} disabled={sharing}>
                            {sharing ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Link2 className="mr-1 h-3.5 w-3.5" />}
                            Share story
                        </Button>
                    </div>
                )}
            </div>
            {shareError && <p className="shrink-0 border-b px-4 py-2 text-xs text-destructive">{shareError}</p>}
            <StoryShareDialog
                open={shareOpen}
                onOpenChange={setShareOpen}
                url={sharePath}
                token={shareToken}
                cars={picked}
                customerName={customerName}
            />
            <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
                <aside className="max-h-72 w-full shrink-0 space-y-4 overflow-y-auto border-b p-4 lg:max-h-none lg:min-h-0 lg:w-80 lg:border-b-0 lg:border-r">
                    <div className="flex items-center justify-between">
                        <p className="text-sm font-medium">Filters</p>
                        <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={clear}>
                            Clear all
                        </button>
                    </div>
                    <label className="block space-y-1 text-xs text-muted-foreground" htmlFor="inventory-customer">
                        Customer
                        <Input id="inventory-customer" value={customerQuery} onChange={(event) => setCustomerQuery(event.target.value)} placeholder={customerName || "Search name or phone"} />
                    </label>
                    {customers.length > 0 && (
                        <div className="rounded-md border bg-background">
                            {customers.map((customer) => {
                                const name = customer.full_name || [customer.first_name, customer.last_name].filter(Boolean).join(" ")
                                return (
                                    <div key={customer.id} className="flex min-h-9 items-center gap-2 px-3 py-1.5 text-sm hover:bg-muted">
                                        <button
                                            type="button"
                                            className="truncate text-left font-medium hover:underline"
                                            onClick={() => void openCustomerLead(customer)}
                                        >
                                            {name}
                                        </button>
                                        <button
                                            type="button"
                                            className="min-w-0 flex-1 truncate text-left text-xs text-muted-foreground"
                                            onClick={() => chooseCustomer(customer)}
                                        >
                                            {customer.postal_code || customer.phone || "Select"}
                                        </button>
                                    </div>
                                )
                            })}
                        </div>
                    )}
                    <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1 text-xs text-muted-foreground" htmlFor="inventory-zip">
                            ZIP
                            <Input id="inventory-zip" value={zip} inputMode="numeric" maxLength={5} onChange={(event) => setZip(event.target.value.replace(/\D/g, "").slice(0, 5))} placeholder="30093" />
                        </label>
                        <label className="space-y-1 text-xs text-muted-foreground" htmlFor="inventory-minutes">
                            Within
                            <select id="inventory-minutes" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={maxMinutes} onChange={(event) => setMaxMinutes(Number(event.target.value))}>
                                {MINUTE_OPTIONS.map((minutes) => (
                                    <option key={minutes} value={minutes}>{minutes} min</option>
                                ))}
                            </select>
                        </label>
                    </div>
                    {data?.drive_status === "unavailable" && (
                        <p className="text-xs text-muted-foreground">Drive time is unavailable for this ZIP, so the minute limit is not applied.</p>
                    )}
                    <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1 text-xs text-muted-foreground" htmlFor="inventory-down">
                            Down payment
                            <Input id="inventory-down" value={downPayment} inputMode="numeric" onChange={(event) => setDownPayment(event.target.value.replace(/\D/g, ""))} placeholder="2000" />
                        </label>
                        <label className="space-y-1 text-xs text-muted-foreground" htmlFor="inventory-credit">
                            Credit
                            <Input id="inventory-credit" value={credit} inputMode="numeric" onChange={(event) => setCredit(event.target.value.replace(/\D/g, "").slice(0, 3))} placeholder="Score" />
                        </label>
                    </div>
                    <FilterChips title="Condition" items={CONDITIONS} selected={condition} onSelect={setCondition} count={conditionCount} />
                    <FilterChips title="Body type" items={BODIES} selected={body} onSelect={setBody} count={bodyCount} />
                    <Range label="Price" min={priceMin} max={priceMax} onMin={setPriceMin} onMax={setPriceMax} />
                    <Range label="Year" min={yearMin} max={yearMax} onMin={setYearMin} onMax={setYearMax} />
                    <Range label="Mileage" min={mileMin} max={mileMax} onMin={setMileMin} onMax={setMileMax} />
                    <div>
                        <p className="mb-2 text-xs text-muted-foreground">Make</p>
                        <FacetButton selected={make === ""} onClick={() => setMake("")} label="All makes" count={makeCount} />
                        {(data?.makes || []).map((item) => (
                            <FacetButton key={item.value} selected={make === item.value} onClick={() => setMake(item.value)} label={item.name} count={item.count} />
                        ))}
                    </div>
                    <div>
                        <p className="mb-2 text-xs text-muted-foreground">Store</p>
                        <FacetButton selected={storeId === ""} onClick={() => setStoreId("")} label="All stores" count={data?.store_count ?? 0} />
                        {selectedStoreMissing && (
                            <p className="mb-1 px-2 text-xs text-muted-foreground">The selected store is outside these filters.</p>
                        )}
                        {(data?.stores || []).map((store) => (
                            <FacetButton
                                key={store.id}
                                selected={storeId === store.id}
                                onClick={() => setStoreId(store.id)}
                                label={store.minutes != null ? `${store.name} · ${store.minutes} min` : store.name}
                                count={store.count}
                            />
                        ))}
                    </div>
                </aside>
                <section className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4">
                    <div className="mb-3 flex flex-wrap items-center gap-2">
                        {chips.map((chip) => (
                            <button key={chip} type="button" className="inline-flex h-8 items-center gap-1 rounded-full bg-primary px-3 text-xs text-primary-foreground" onClick={() => setChips(chips.filter((item) => item !== chip))}>
                                {chip} <X className="h-3 w-3" />
                            </button>
                        ))}
                        <div className="relative z-20 min-w-48 flex-1">
                            <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                            <Input
                                value={chipDraft}
                                onChange={(event) => setChipDraft(event.target.value)}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter") {
                                        event.preventDefault()
                                        addChip()
                                    }
                                }}
                                placeholder="Type a name, or several models"
                                className="pl-8"
                                aria-label="Search inventory"
                                aria-autocomplete="list"
                            />
                            {chipDraft.trim().length >= 2 && suggestions.length > 0 && (
                                <ul className="absolute left-0 right-0 top-full z-30 mt-1 max-h-64 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
                                    {suggestions.map((item) => (
                                        <li key={`${item.label}-${item.value}`}>
                                            <button
                                                type="button"
                                                className="flex min-h-9 w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted"
                                                onMouseDown={(event) => {
                                                    event.preventDefault()
                                                    addNamed(item.value)
                                                }}
                                            >
                                                <span className="min-w-0 truncate">{item.label}</span>
                                                <span className="shrink-0 text-xs text-muted-foreground">{item.count}</span>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                        <select className="h-9 rounded-md border bg-background px-2 text-sm" value={sort} onChange={(event) => setSort(event.target.value)} aria-label="Sort">
                            <option value="nearest">Nearest first</option>
                            <option value="price_asc">Price low</option>
                            <option value="price_desc">Price high</option>
                            <option value="year">Newest year</option>
                            <option value="mileage">Lowest miles</option>
                        </select>
                        <Button type="button" variant={grid ? "default" : "outline"} size="icon" onClick={() => setGrid(true)} aria-label="Grid">
                            <LayoutGrid className="h-4 w-4" />
                        </Button>
                        <Button type="button" variant={!grid ? "default" : "outline"} size="icon" onClick={() => setGrid(false)} aria-label="List">
                            <List className="h-4 w-4" />
                        </Button>
                    </div>
                    {loading ? (
                        <div className="flex justify-center py-16"><Loader2 className="h-5 w-5 animate-spin" /></div>
                    ) : !data?.items.length ? (
                        <div className="rounded-lg border border-dashed px-4 py-16 text-center text-sm text-muted-foreground">
                            No cars match these filters.
                        </div>
                    ) : (
                        <>
                            <div className={grid ? "grid gap-3 sm:grid-cols-2 xl:grid-cols-3" : "space-y-2"}>
                                {data.items.map((car) => (
                                    <CarCard key={car.id} car={car} compact={!grid} selected={picked.some((item) => item.id === car.id)} onPick={() => togglePick(car)} />
                                ))}
                            </div>
                            {shown < total && (
                                <div className="flex justify-center py-6">
                                    <Button type="button" variant="outline" disabled={loadingMore} onClick={() => load(shown, true)}>
                                        {loadingMore ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                                        Show more
                                    </Button>
                                </div>
                            )}
                        </>
                    )}
                </section>
            </div>
        </div>
    )
}

function FilterChips({
    title,
    items,
    selected,
    onSelect,
    count,
}: {
    title: string
    items: { id: string; label: string }[]
    selected: string
    onSelect: (id: string) => void
    count: (id: string) => number
}) {
    return (
        <div>
            <p className="mb-2 text-xs text-muted-foreground">{title}</p>
            <div className="flex flex-wrap gap-2">
                {items.map((item) => (
                    <button
                        key={item.id || "any"}
                        type="button"
                        onClick={() => onSelect(item.id)}
                        className={`h-8 rounded-full border px-3 text-xs ${selected === item.id ? "border-primary bg-primary text-primary-foreground" : "bg-background"}`}
                    >
                        {item.label} {count(item.id)}
                    </button>
                ))}
            </div>
        </div>
    )
}

function FacetButton({
    selected,
    onClick,
    label,
    count,
}: {
    selected: boolean
    onClick: () => void
    label: string
    count: number
}) {
    return (
        <button type="button" onClick={onClick} className={`mb-1 flex min-h-9 w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm ${selected ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>
            <span className="min-w-0 truncate">{label}</span>
            <span>{count}</span>
        </button>
    )
}

function CarPhotos({
    photos,
    title,
    compact,
}: {
    photos: string[]
    title: string
    compact: boolean
}) {
    const [index, setIndex] = React.useState(0)
    const [open, setOpen] = React.useState(false)
    const count = photos.length
    const safe = count ? ((index % count) + count) % count : 0
    const photo = photos[safe]

    const step = (direction: number, event?: React.MouseEvent) => {
        event?.preventDefault()
        event?.stopPropagation()
        if (count < 2) return
        setIndex((current) => (current + direction + count) % count)
    }

    React.useEffect(() => {
        if (!open) return
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") setOpen(false)
            if (event.key === "ArrowRight") setIndex((current) => (current + 1) % count)
            if (event.key === "ArrowLeft") setIndex((current) => (current - 1 + count) % count)
        }
        window.addEventListener("keydown", onKey)
        return () => window.removeEventListener("keydown", onKey)
    }, [count, open])

    const arrows = (large: boolean) => count > 1 ? (
        <>
            <button
                type="button"
                aria-label="Previous photo"
                className={`absolute top-1/2 z-10 flex -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white ${large ? "left-3 h-11 w-11" : "left-1 h-7 w-7"}`}
                onClick={(event) => step(-1, event)}
            >
                <ChevronLeft className={`mx-auto ${large ? "h-6 w-6" : "h-4 w-4"}`} />
            </button>
            <button
                type="button"
                aria-label="Next photo"
                className={`absolute top-1/2 z-10 flex -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white ${large ? "right-3 h-11 w-11" : "right-1 h-7 w-7"}`}
                onClick={(event) => step(1, event)}
            >
                <ChevronRight className={`mx-auto ${large ? "h-6 w-6" : "h-4 w-4"}`} />
            </button>
        </>
    ) : null

    return (
        <div className={`relative shrink-0 bg-muted ${compact ? "h-24 w-32" : "aspect-[16/10]"}`}>
            <button
                type="button"
                className="absolute inset-0"
                onClick={() => photo && setOpen(true)}
                aria-label={photo ? `Open ${title} photos` : "No photo"}
            >
                {photo ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={photo} alt={title} className="h-full w-full object-contain" />
                ) : (
                    <span className="flex h-full items-center justify-center text-xs text-muted-foreground">No photo</span>
                )}
            </button>
            {arrows(false)}
            {count > 1 && (
                <span className="pointer-events-none absolute right-2 top-2 z-10 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">{safe + 1}/{count}</span>
            )}
            {open && photo && typeof document !== "undefined" && createPortal(
                <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black" onClick={() => setOpen(false)}>
                    <button type="button" aria-label="Close photos" className="absolute right-4 top-4 z-10 rounded-full bg-white/15 p-2 text-white" onClick={() => setOpen(false)}>
                        <X className="h-5 w-5" />
                    </button>
                    {arrows(true)}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                        src={photo}
                        alt={title}
                        className="max-h-[90dvh] max-w-[92vw] object-contain"
                        onClick={(event) => event.stopPropagation()}
                    />
                    <p className="pointer-events-none absolute bottom-4 text-sm text-white">{safe + 1}/{count}</p>
                </div>,
                document.body,
            )}
        </div>
    )
}

function CarCard({
    car,
    compact,
    selected,
    onPick,
}: {
    car: InventoryCar
    compact: boolean
    selected: boolean
    onPick: () => void
}) {
    return (
        <article className={`overflow-hidden rounded-xl border bg-card ${compact ? "flex" : ""}`}>
            <CarPhotos
                photos={car.photos?.length ? car.photos : car.photo ? [car.photo] : []}
                title={car.title}
                compact={compact}
            />
            <div className="min-w-0 flex-1 space-y-1 p-3">
                <h2 className="font-medium leading-tight">{car.title}</h2>
                <p className="text-xs text-muted-foreground">
                    {car.store}
                    {car.mileage != null ? ` · ${miles(car.mileage)}` : ""}
                    {car.minutes != null ? ` · ${car.minutes} min` : ""}
                </p>
                <p className="text-xs text-muted-foreground">
                    {[car.certified ? "Certified" : car.condition, car.lot_status, car.last_seen_at ? `checked ${when(car.last_seen_at)}` : ""].filter(Boolean).join(" · ")}
                </p>
                {!compact && <p className="pt-1 text-[10px] uppercase tracking-wide text-muted-foreground">Out the door</p>}
                <p className={compact ? "text-base font-semibold" : "text-xl font-semibold"}>{money(car.price) || "Call for price"}</p>
                {car.base_price != null && car.fee_total != null && (
                    <p className="text-xs text-muted-foreground">{money(car.base_price)} + {money(car.fee_total)} fees</p>
                )}
                <div className="flex items-center gap-2 pt-1">
                    <Button type="button" size="sm" variant={selected ? "default" : "outline"} onClick={onPick}>
                        {selected ? <Check className="mr-1 h-3.5 w-3.5" /> : null}
                        {selected ? "Picked" : "Pick"}
                    </Button>
                    {car.listing_url && (
                        <a href={car.listing_url} target="_blank" rel="noreferrer" className="text-xs text-primary underline">
                            Listing
                        </a>
                    )}
                </div>
            </div>
        </article>
    )
}

function Range({
    label,
    min,
    max,
    onMin,
    onMax,
}: {
    label: string
    min: string
    max: string
    onMin: (value: string) => void
    onMax: (value: string) => void
}) {
    const slug = label.toLowerCase()
    return (
        <div>
            <p className="mb-1 text-xs text-muted-foreground">{label}</p>
            <div className="grid grid-cols-2 gap-2">
                <Input id={`${slug}-from`} aria-label={`${label} from`} value={min} onChange={(event) => onMin(event.target.value.replace(/[^\d]/g, ""))} placeholder="From" />
                <Input id={`${slug}-to`} aria-label={`${label} to`} value={max} onChange={(event) => onMax(event.target.value.replace(/[^\d]/g, ""))} placeholder="To" />
            </div>
        </div>
    )
}

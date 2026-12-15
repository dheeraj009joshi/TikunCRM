"use client"

import * as React from "react"
import { Check, LayoutGrid, List, Loader2, Search, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { CustomerService, type Customer } from "@/services/customer-service"
import { InventoryService, type InventoryCar, type InventorySearch } from "@/services/inventory-service"

const MINUTE_OPTIONS = [15, 30, 45, 60, 90]
const BODIES = [
    { id: "", label: "Any body" },
    { id: "suv", label: "SUV" },
    { id: "truck", label: "Truck" },
    { id: "sedan", label: "Car / sedan" },
    { id: "van", label: "Van" },
]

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

export default function InventoryPage() {
    const [zip, setZip] = React.useState("")
    const [maxMinutes, setMaxMinutes] = React.useState(45)
    const [downPayment, setDownPayment] = React.useState("")
    const [credit, setCredit] = React.useState("")
    const [body, setBody] = React.useState("")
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
    const [data, setData] = React.useState<InventorySearch | null>(null)
    const [loading, setLoading] = React.useState(true)
    const [picked, setPicked] = React.useState<InventoryCar[]>([])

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

    React.useEffect(() => {
        const handle = window.setTimeout(() => {
            setLoading(true)
            const zipDigits = zip.replace(/\D/g, "").slice(0, 5)
            InventoryService.search({
                postal_code: zipDigits.length === 5 ? zipDigits : undefined,
                max_minutes: zipDigits.length === 5 ? maxMinutes : undefined,
                body: body || undefined,
                price_min: priceMin ? Number(priceMin) : undefined,
                price_max: priceMax ? Number(priceMax) : undefined,
                year_min: yearMin ? Number(yearMin) : undefined,
                year_max: yearMax ? Number(yearMax) : undefined,
                mileage_min: mileMin ? Number(mileMin) : undefined,
                mileage_max: mileMax ? Number(mileMax) : undefined,
                store_id: storeId || undefined,
                q: chips.join("|") || undefined,
                sort,
                limit: 24,
            })
                .then(setData)
                .catch(() => setData({ total: 0, any_count: 0, store_count: 0, items: [], body_counts: {}, stores: [] }))
                .finally(() => setLoading(false))
        }, 300)
        return () => window.clearTimeout(handle)
    }, [zip, maxMinutes, body, priceMin, priceMax, yearMin, yearMax, mileMin, mileMax, storeId, chips, sort])

    const clear = () => {
        setZip("")
        setMaxMinutes(45)
        setDownPayment("")
        setCredit("")
        setBody("")
        setPriceMin("")
        setPriceMax("")
        setYearMin("")
        setYearMax("")
        setMileMin("")
        setMileMax("")
        setStoreId("")
        setChips([])
        setCustomerQuery("")
        setCustomerName("")
        setPicked([])
    }

    const chooseCustomer = (customer: Customer) => {
        const name = customer.full_name || [customer.first_name, customer.last_name].filter(Boolean).join(" ")
        setCustomerName(name)
        setCustomerQuery("")
        setCustomers([])
        if (customer.postal_code) setZip(customer.postal_code.replace(/\D/g, "").slice(0, 5))
        if (customer.credit_score) setCredit(String(customer.credit_score))
    }

    const addChip = () => {
        const next = chipDraft.trim()
        if (!next || chips.some((chip) => chip.toLowerCase() === next.toLowerCase())) {
            setChipDraft("")
            return
        }
        setChips([...chips, next])
        setChipDraft("")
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

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
                <div>
                    <h1 className="text-lg font-semibold">Inventory</h1>
                    <p className="text-sm text-muted-foreground">
                        {data ? `${data.total} cars` : "Cars"}
                        {customerName ? ` for ${customerName}` : ""}
                        {downPayment ? ` · $${Number(downPayment).toLocaleString()} down` : ""}
                        {credit ? ` · credit ${credit}` : ""}
                    </p>
                </div>
                {picked.length > 0 && (
                    <p className="text-sm font-medium">{picked.length} picked</p>
                )}
            </div>
            <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
                <aside className="w-full shrink-0 space-y-4 border-b p-4 lg:sticky lg:top-0 lg:max-h-[calc(100vh-7rem)] lg:w-72 lg:overflow-y-auto lg:border-b-0 lg:border-r">
                    <div className="flex items-center justify-between">
                        <p className="text-sm font-medium">Filters</p>
                        <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={clear}>
                            Clear all
                        </button>
                    </div>
                    <label className="block space-y-1 text-xs text-muted-foreground">
                        Customer
                        <Input value={customerQuery} onChange={(event) => setCustomerQuery(event.target.value)} placeholder={customerName || "Search name or phone"} />
                    </label>
                    {customers.length > 0 && (
                        <div className="rounded-md border bg-background">
                            {customers.map((customer) => (
                                <button
                                    key={customer.id}
                                    type="button"
                                    className="block w-full px-3 py-2 text-left text-sm hover:bg-muted"
                                    onClick={() => chooseCustomer(customer)}
                                >
                                    {customer.full_name || customer.first_name}
                                    <span className="ml-2 text-xs text-muted-foreground">{customer.postal_code || customer.phone}</span>
                                </button>
                            ))}
                        </div>
                    )}
                    <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1 text-xs text-muted-foreground">
                            ZIP
                            <Input value={zip} inputMode="numeric" maxLength={5} onChange={(event) => setZip(event.target.value.replace(/\D/g, "").slice(0, 5))} placeholder="30093" />
                        </label>
                        <label className="space-y-1 text-xs text-muted-foreground">
                            Within
                            <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={maxMinutes} onChange={(event) => setMaxMinutes(Number(event.target.value))}>
                                {MINUTE_OPTIONS.map((minutes) => (
                                    <option key={minutes} value={minutes}>{minutes} min</option>
                                ))}
                            </select>
                        </label>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1 text-xs text-muted-foreground">
                            Down payment
                            <Input value={downPayment} inputMode="numeric" onChange={(event) => setDownPayment(event.target.value.replace(/\D/g, ""))} placeholder="2000" />
                        </label>
                        <label className="space-y-1 text-xs text-muted-foreground">
                            Credit
                            <Input value={credit} inputMode="numeric" onChange={(event) => setCredit(event.target.value.replace(/\D/g, "").slice(0, 3))} placeholder="Score" />
                        </label>
                    </div>
                    <div>
                        <p className="mb-2 text-xs text-muted-foreground">Body type</p>
                        <div className="flex flex-wrap gap-2">
                            {BODIES.map((item) => (
                                <button
                                    key={item.id || "any"}
                                    type="button"
                                    onClick={() => setBody(item.id)}
                                    className={`rounded-full border px-3 py-1 text-xs ${body === item.id ? "border-primary bg-primary text-primary-foreground" : "bg-background"}`}
                                >
                                    {item.label} {bodyCount(item.id)}
                                </button>
                            ))}
                        </div>
                    </div>
                    <Range label="Price" min={priceMin} max={priceMax} onMin={setPriceMin} onMax={setPriceMax} />
                    <Range label="Year" min={yearMin} max={yearMax} onMin={setYearMin} onMax={setYearMax} />
                    <Range label="Mileage" min={mileMin} max={mileMax} onMin={setMileMin} onMax={setMileMax} />
                    <div>
                        <p className="mb-2 text-xs text-muted-foreground">Store</p>
                        <button type="button" onClick={() => setStoreId("")} className={`mb-1 flex w-full items-center justify-between rounded-md px-2 py-1.5 text-sm ${storeId === "" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>
                            <span>All stores</span>
                            <span>{data?.store_count ?? 0}</span>
                        </button>
                        {(data?.stores || []).map((store) => (
                            <button key={store.id} type="button" onClick={() => setStoreId(store.id)} className={`mb-1 flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm ${storeId === store.id ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>
                                <span>
                                    {store.name}
                                    {store.minutes != null && <span className="ml-1 text-xs opacity-80">{store.minutes} min</span>}
                                </span>
                                <span>{store.count}</span>
                            </button>
                        ))}
                    </div>
                </aside>
                <section className="min-w-0 flex-1 overflow-y-auto p-4">
                    <div className="mb-3 flex flex-wrap items-center gap-2">
                        {chips.map((chip) => (
                            <button key={chip} type="button" className="inline-flex items-center gap-1 rounded-full bg-primary px-2 py-1 text-xs text-primary-foreground" onClick={() => setChips(chips.filter((item) => item !== chip))}>
                                {chip} <X className="h-3 w-3" />
                            </button>
                        ))}
                        <div className="relative min-w-48 flex-1">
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
                                placeholder="Type a model, press Enter"
                                className="pl-8"
                            />
                        </div>
                        <select className="h-9 rounded-md border bg-background px-2 text-sm" value={sort} onChange={(event) => setSort(event.target.value)}>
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
                            No cars match these filters. Saved inventory shows up after a store crawl is uploaded.
                        </div>
                    ) : (
                        <div className={grid ? "grid gap-3 sm:grid-cols-2 xl:grid-cols-3" : "space-y-3"}>
                            {data.items.map((car) => {
                                const selected = picked.some((item) => item.id === car.id)
                                return (
                                    <article key={car.id} className="overflow-hidden rounded-xl border bg-card">
                                        <div className="relative aspect-[16/10] bg-muted">
                                            {car.photo ? (
                                                // eslint-disable-next-line @next/next/no-img-element
                                                <img src={car.photo} alt="" className="h-full w-full object-cover" />
                                            ) : (
                                                <div className="flex h-full items-center justify-center text-sm text-muted-foreground">No photo</div>
                                            )}
                                            {car.photo_count > 1 && (
                                                <span className="absolute right-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">1/{car.photo_count}</span>
                                            )}
                                        </div>
                                        <div className="space-y-1 p-3">
                                            <h2 className="font-medium leading-tight">{car.title}</h2>
                                            <p className="text-xs text-muted-foreground">
                                                {car.store}
                                                {car.mileage != null ? ` · ${miles(car.mileage)}` : ""}
                                                {car.minutes != null ? ` · ${car.minutes} min` : ""}
                                            </p>
                                            <p className="text-xs text-muted-foreground">
                                                {[car.condition, car.lot_status, car.last_seen_at ? `checked ${when(car.last_seen_at)}` : ""].filter(Boolean).join(" · ")}
                                            </p>
                                            <p className="pt-1 text-[10px] uppercase tracking-wide text-muted-foreground">Out the door</p>
                                            <p className="text-xl font-semibold">{money(car.price) || "Call for price"}</p>
                                            {car.base_price != null && car.fee_total != null && (
                                                <p className="text-xs text-muted-foreground">{money(car.base_price)} + {money(car.fee_total)} fees</p>
                                            )}
                                            <div className="flex items-center gap-2 pt-2">
                                                <Button type="button" size="sm" variant={selected ? "default" : "outline"} onClick={() => togglePick(car)}>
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
                            })}
                        </div>
                    )}
                </section>
            </div>
        </div>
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
    return (
        <div>
            <p className="mb-1 text-xs text-muted-foreground">{label}</p>
            <div className="grid grid-cols-2 gap-2">
                <Input value={min} onChange={(event) => onMin(event.target.value.replace(/[^\d]/g, ""))} placeholder="From" />
                <Input value={max} onChange={(event) => onMax(event.target.value.replace(/[^\d]/g, ""))} placeholder="To" />
            </div>
        </div>
    )
}

"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import QRCode from "react-qr-code"
import {
    Loader2,
    FileText,
    Calendar,
    Copy,
    Check,
    ShieldOff,
    Download,
    User,
    Phone,
    Mail,
    MapPin,
    DollarSign,
    Car,
    Repeat,
    SlidersHorizontal,
    Landmark,
    Gauge,
    MessageSquareText,
    ChevronDown,
} from "lucide-react"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { EligibilityPanel } from "@/components/eligibility/eligibility-panel"
import { useRole } from "@/hooks/use-role"
import { useDealershipTimezone } from "@/hooks/use-dealership-timezone"
import { formatDateInDealershipTimezone, getTimezoneAbbreviation } from "@/utils/timezone"
import { AppointmentService } from "@/services/appointment-service"
import { DealershipService } from "@/services/dealership-service"
import {
    copyGuestQrImageToClipboard,
    copyGuestWhatsAppMessageToClipboard,
    eligibilityToWhatsAppInfoItems,
    exportGuestQrPng,
    resolveDownPaymentDisplay,
} from "@/lib/qr-export"
import {
    GuestService,
    type Guest,
    type GuestDocument,
    type GuestUpdatePayload,
} from "@/services/guest-service"
import { EligibilityService, type EligibilityAssessment } from "@/services/eligibility-service"
import { LeadService } from "@/services/lead-service"
import { StipsService } from "@/services/stips-service"

interface GuestFormModalProps {
    isOpen: boolean
    onClose: () => void
    leadId: string
    appointmentId?: string | null
    dealershipId?: string | null
    onComplete?: () => void
    onTrustScoreChange?: (score: number) => void
}

type FieldDef = {
    key: keyof Guest
    label: string
    type?: string
    full?: boolean
    icon?: React.ComponentType<{ className?: string }>
}

const SECTIONS: { title: string; fields: FieldDef[] }[] = [
    {
        title: "Contact",
        fields: [
            { key: "full_name", label: "Full name", icon: User, full: true },
            { key: "phone", label: "Phone", icon: Phone },
            { key: "email", label: "Email", icon: Mail },
            { key: "address", label: "Address", icon: MapPin, full: true },
            { key: "city", label: "City" },
            { key: "state", label: "State" },
            { key: "postal_code", label: "Postal code" },
        ],
    },
    {
        title: "Deal details",
        fields: [
            { key: "down_payment", label: "Down payment", type: "number", icon: DollarSign },
            { key: "vehicle_of_interest", label: "Vehicle of interest", icon: Car, full: true },
        ],
    },
]

const STATUS_LABEL: Record<string, string> = {
    draft: "Draft",
    ready: "Ready",
    checked_in: "Checked in",
    completed: "Completed",
}

function guestToPayload(guest: Guest): GuestUpdatePayload {
    const payoffNum =
        guest.payoff != null && guest.payoff !== ("" as unknown) ? Number(guest.payoff) : null
    const hasPayoff = payoffNum != null && !Number.isNaN(payoffNum) && payoffNum > 0
    const milesNum =
        guest.miles != null && guest.miles !== ("" as unknown) ? Number(guest.miles) : null

    return {
        full_name: guest.full_name ?? null,
        phone: guest.phone ?? null,
        email: guest.email ?? null,
        address: guest.address ?? null,
        city: guest.city ?? null,
        state: guest.state ?? null,
        postal_code: guest.postal_code ?? null,
        down_payment:
            guest.down_payment != null && guest.down_payment !== ("" as unknown)
                ? Number(guest.down_payment)
                : null,
        vehicle_of_interest: guest.vehicle_of_interest ?? null,
        trade_in: guest.trade_in ?? null,
        payoff: hasPayoff ? payoffNum : null,
        payoff_bank: hasPayoff ? guest.payoff_bank?.trim() || null : null,
        miles: milesNum != null && !Number.isNaN(milesNum) ? milesNum : null,
        notes: guest.notes ?? null,
    }
}

function hasPayoffValue(guest: Guest): boolean {
    const raw = guest.payoff
    if (raw == null || raw === ("" as unknown)) return false
    const n = Number(raw)
    return !Number.isNaN(n) && n > 0
}

function shareUrlForGuest(guest: Guest): string | null {
    if (guest.share_token && !guest.share_revoked) {
        return `${window.location.origin}/g/${guest.share_token}`
    }
    return null
}

export function GuestFormModal({
    isOpen,
    onClose,
    leadId,
    appointmentId,
    dealershipId,
    onComplete,
    onTrustScoreChange,
}: GuestFormModalProps) {
    const [guest, setGuest] = React.useState<Guest | null>(null)
    const [documents, setDocuments] = React.useState<GuestDocument[]>([])
    const [eligibility, setEligibility] = React.useState<EligibilityAssessment | null>(null)
    const [leadDownPayment, setLeadDownPayment] = React.useState<number | null>(null)
    const [isLoading, setIsLoading] = React.useState(false)
    const [saveStatus, setSaveStatus] = React.useState<"idle" | "saving" | "saved" | "error">("idle")
    const [shareUrl, setShareUrl] = React.useState<string | null>(null)
    const [appointmentAt, setAppointmentAt] = React.useState<string | null>(null)
    const [confirmedAt, setConfirmedAt] = React.useState<string | null>(null)
    const [dealershipName, setDealershipName] = React.useState<string | null>(null)
    const [dealershipTimezone, setDealershipTimezone] = React.useState<string | null>(null)
    const [copiedLink, setCopiedLink] = React.useState(false)
    const [copiedImage, setCopiedImage] = React.useState(false)
    const [copyingImage, setCopyingImage] = React.useState(false)
    const [copiedMessage, setCopiedMessage] = React.useState(false)
    const [copyingMessage, setCopyingMessage] = React.useState(false)
    const [error, setError] = React.useState<string | null>(null)
    const [openSections, setOpenSections] = React.useState<Record<string, boolean>>({})
    const saveTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
    const guestRef = React.useRef<Guest | null>(null)
    const qrContainerRef = React.useRef<HTMLButtonElement>(null)
    const router = useRouter()
    const { isSuperAdmin, isDealershipLevel, isBdc } = useRole()
    const canManageCriteria = isSuperAdmin || isDealershipLevel || isBdc
    const { dealershipTimezone: hookTimezone } = useDealershipTimezone()
    const tzAbbr = getTimezoneAbbreviation(hookTimezone)

    guestRef.current = guest

    const persistGuest = React.useCallback(async (nextGuest: Guest) => {
        setSaveStatus("saving")
        setError(null)
        try {
            const updated = await GuestService.update(nextGuest.id, guestToPayload(nextGuest))
            setGuest(updated)
            guestRef.current = updated
            const url = shareUrlForGuest(updated)
            if (url) setShareUrl(url)
            setSaveStatus("saved")
        } catch (e) {
            console.error("Failed to save guest", e)
            setSaveStatus("error")
            setError("Failed to save guest details")
        }
    }, [])

    const scheduleSave = React.useCallback(() => {
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
        saveTimerRef.current = setTimeout(() => {
            const current = guestRef.current
            if (current) void persistGuest(current)
        }, 600)
    }, [persistGuest])

    React.useEffect(() => {
        if (!isOpen) {
            if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
            setGuest(null)
            setDocuments([])
            setEligibility(null)
            setLeadDownPayment(null)
            setShareUrl(null)
            setAppointmentAt(null)
            setConfirmedAt(null)
            setDealershipName(null)
            setDealershipTimezone(null)
            setError(null)
            setSaveStatus("idle")
            setOpenSections({})
            return
        }

        let cancelled = false
        setIsLoading(true)
        setError(null)

        GuestService.getOrCreate({
            lead_id: leadId,
            appointment_id: appointmentId || null,
            dealership_id: dealershipId || null,
        })
            .then(async (g) => {
                if (cancelled) return
                setGuest(g)
                guestRef.current = g
                setShareUrl(shareUrlForGuest(g))

                // Documents: guest stips first, then lead stips as fallback
                try {
                    let docs = await GuestService.getDocuments(g.id)
                    if (!docs.length && (g.lead_id || leadId)) {
                        try {
                            const stipDocs = await StipsService.listDocuments(g.lead_id || leadId)
                            docs = stipDocs.map((d) => ({
                                id: d.id,
                                category_name: d.category_name,
                                file_name: d.file_name,
                                content_type: d.content_type,
                                uploaded_at: d.uploaded_at,
                            }))
                        } catch {
                            /* lead stips best-effort */
                        }
                    }
                    if (!cancelled) setDocuments(docs)
                } catch {
                    /* documents are best-effort */
                }

                // Trust score / eligibility (license, credit, down payment criteria, etc.)
                try {
                    const assessment = await EligibilityService.getAssessment("guest", g.id)
                    if (!cancelled) setEligibility(assessment)
                } catch {
                    try {
                        if (g.lead_id || leadId) {
                            const assessment = await EligibilityService.getAssessment(
                                "lead",
                                g.lead_id || leadId
                            )
                            if (!cancelled) setEligibility(assessment)
                        }
                    } catch {
                        /* eligibility best-effort */
                    }
                }

                // Lead meta down payment fallback when guest field is empty
                try {
                    const lead = await LeadService.getLead(g.lead_id || leadId)
                    const meta = lead.meta_data || {}
                    const raw =
                        (lead as { down_payment?: number | string | null }).down_payment ??
                        meta.downpayment ??
                        meta.down_payment
                    const n = raw != null && String(raw).trim() !== "" ? Number(raw) : NaN
                    if (!cancelled) setLeadDownPayment(Number.isNaN(n) ? null : n)
                } catch {
                    /* lead fetch best-effort */
                }

                // Fetch appointment to get scheduled_at and its dealership_id
                const resolvedApptId = appointmentId || g.appointment_id
                let scheduledAt: string | null = null
                let confirmed: string | null = null
                let apptDealershipId: string | null = null
                if (resolvedApptId) {
                    try {
                        const appt = await AppointmentService.get(resolvedApptId)
                        scheduledAt = appt.scheduled_at
                        confirmed = appt.confirmed_at ?? null
                        apptDealershipId = appt.dealership_id || null
                    } catch {
                        /* fall back to lead appointments */
                    }
                }
                if (!scheduledAt) {
                    try {
                        const res = await AppointmentService.list({ lead_id: leadId, page_size: 20 })
                        const items = res.items || []
                        const upcoming = items
                            .filter((a) => ["scheduled", "confirmed"].includes(a.status))
                            .sort(
                                (a, b) =>
                                    new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime()
                            )[0]
                        const latest = [...items].sort(
                            (a, b) => new Date(b.scheduled_at).getTime() - new Date(a.scheduled_at).getTime()
                        )[0]
                        const chosen = upcoming || latest
                        scheduledAt = chosen?.scheduled_at ?? null
                        confirmed = chosen?.confirmed_at ?? null
                        if (!apptDealershipId && chosen?.dealership_id) {
                            apptDealershipId = chosen.dealership_id
                        }
                    } catch {
                        scheduledAt = null
                    }
                }
                if (!cancelled) {
                    setAppointmentAt(scheduledAt)
                    setConfirmedAt(confirmed)
                }

                // Resolve dealership timezone: appointment > prop > guest record
                const resolvedDealershipId = apptDealershipId || dealershipId || g.dealership_id || null
                if (resolvedDealershipId && !cancelled) {
                    try {
                        const d = await DealershipService.getDealership(resolvedDealershipId)
                        if (!cancelled) {
                            setDealershipName(d.name || null)
                            setDealershipTimezone(d.timezone || null)
                        }
                    } catch {
                        if (!cancelled) {
                            setDealershipName(null)
                            setDealershipTimezone(null)
                        }
                    }
                } else if (!cancelled) {
                    setDealershipName(null)
                    setDealershipTimezone(null)
                }
            })
            .catch((e) => {
                if (cancelled) return
                console.error("Failed to load guest profile", e)
                setError("Failed to load guest profile")
            })
            .finally(() => {
                if (!cancelled) setIsLoading(false)
            })

        return () => {
            cancelled = true
            if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
        }
    }, [isOpen, leadId, appointmentId, dealershipId])

    const setField = (key: keyof Guest, value: string) => {
        setGuest((prev) => {
            if (!prev) return prev
            const next: Guest = { ...prev, [key]: value }
            if (key === "payoff") {
                const n = Number(value)
                if (!value.trim() || Number.isNaN(n) || n <= 0) {
                    next.payoff_bank = null
                }
            }
            guestRef.current = next
            return next
        })
        scheduleSave()
    }

    const renderIconField = (
        f: FieldDef,
        guestData: Guest,
        className = ""
    ) => {
        const Icon = f.icon
        return (
            <div key={String(f.key)} className={`space-y-1.5 ${f.full ? "col-span-2" : ""} ${className}`}>
                <Label className="text-xs text-muted-foreground">{f.label}</Label>
                <div className="relative">
                    {Icon && (
                        <Icon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    )}
                    <Input
                        type={f.type || "text"}
                        className={Icon ? "pl-9" : ""}
                        value={(guestData[f.key] as string | number | null) ?? ""}
                        onChange={(e) => setField(f.key, e.target.value)}
                        placeholder={
                            f.key === "payoff"
                                ? "25000"
                                : f.key === "miles"
                                  ? "35000"
                                  : undefined
                        }
                    />
                </div>
            </div>
        )
    }

    const handleRevoke = async () => {
        if (!guest) return
        try {
            const updated = await GuestService.revokeShare(guest.id)
            setGuest(updated)
            setShareUrl(null)
        } catch (e) {
            console.error("Failed to revoke share", e)
        }
    }

    /** Fresh query param each copy so WhatsApp/etc. re-fetch OG preview (not the cached generic one). */
    const shareUrlWithCacheBust = (url: string) =>
        `${url}${url.includes("?") ? "&" : "?"}v=${Date.now()}`

    const handleCopyLink = async () => {
        if (!shareUrl) return
        try {
            await navigator.clipboard.writeText(shareUrlWithCacheBust(shareUrl))
            setCopiedLink(true)
            setTimeout(() => setCopiedLink(false), 1500)
        } catch {
            /* clipboard may be unavailable */
        }
    }

    const qrImageOptions = () => {
        const svg = qrContainerRef.current?.querySelector("svg")
        if (!svg || !guest) return null
        return {
            svg,
            guestName: guest.full_name || "Guest",
            appointmentAt,
            dealershipName,
            dealershipTimezone: dealershipTimezone || hookTimezone,
            includeDetails: false,
        }
    }

    /** Step 1: copy the clean QR card image (dealership / name / appointment). */
    const handleCopyQrImage = async () => {
        const options = qrImageOptions()
        if (!options || copyingImage || copyingMessage) return
        setCopyingImage(true)
        setError(null)
        try {
            await copyGuestQrImageToClipboard(options)
            setCopiedImage(true)
            setTimeout(() => setCopiedImage(false), 2000)
        } catch (e) {
            console.error("Failed to copy QR image", e)
            setError("Could not copy image — try Export QR or use Chrome/Safari on HTTPS.")
        } finally {
            setCopyingImage(false)
        }
    }

    /** Step 2: copy Customer/Info text with clickable profile URL. */
    const handleCopyMessage = async () => {
        if (!guest || !shareUrl || copyingImage || copyingMessage) return
        setCopyingMessage(true)
        setError(null)
        try {
            const current = guestRef.current || guest

            // Refresh docs right before copy in case stips were just uploaded
            let docs = documents
            try {
                const latest = await GuestService.getDocuments(current.id)
                if (latest.length) docs = latest
                else if (current.lead_id || leadId) {
                    const stipDocs = await StipsService.listDocuments(current.lead_id || leadId)
                    if (stipDocs.length) {
                        docs = stipDocs.map((d) => ({
                            id: d.id,
                            category_name: d.category_name,
                            file_name: d.file_name,
                            content_type: d.content_type,
                            uploaded_at: d.uploaded_at,
                        }))
                    }
                }
                setDocuments(docs)
            } catch {
                /* keep cached docs */
            }

            let assessment = eligibility
            try {
                assessment = await EligibilityService.getAssessment("guest", current.id)
                setEligibility(assessment)
            } catch {
                /* keep cached assessment */
            }

            // Prefer trust-score range (e.g. "2000-3000"); ignore junk auto codes like 4
            const downPayment = resolveDownPaymentDisplay({
                guestDownPayment: current.down_payment,
                leadDownPayment,
                assessment,
            })

            await copyGuestWhatsAppMessageToClipboard({
                guestName: current.full_name || "Guest",
                phone: current.phone,
                email: current.email,
                appointmentAt,
                confirmedAt,
                dealershipTimezone: dealershipTimezone || hookTimezone,
                downPayment,
                vehicleOfInterest: current.vehicle_of_interest,
                tradeIn: current.trade_in,
                payoff: current.payoff,
                payoffBank: current.payoff_bank,
                miles: current.miles,
                documents: docs,
                infoItems: eligibilityToWhatsAppInfoItems(assessment),
                shareUrl: shareUrlWithCacheBust(shareUrl),
            })
            setCopiedMessage(true)
            setTimeout(() => setCopiedMessage(false), 2500)
        } catch (e) {
            console.error("Failed to copy message", e)
            setError("Could not copy message text.")
        } finally {
            setCopyingMessage(false)
        }
    }

    const handleExportQr = async () => {
        const options = qrImageOptions()
        if (!options) return
        try {
            await exportGuestQrPng(options)
        } catch (e) {
            console.error("Failed to export QR", e)
            setError("Failed to export QR code")
        }
    }

    const handleFinish = () => {
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
        const current = guestRef.current
        if (current) void persistGuest(current).finally(() => {
            onComplete?.()
            onClose()
        })
        else {
            onComplete?.()
            onClose()
        }
    }

    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && handleFinish()}>
            <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto p-0 gap-0">
                <DialogHeader className="space-y-0 border-b px-6 py-4">
                    <div className="flex items-center gap-3">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary text-base font-semibold">
                            {(guest?.full_name || "G").charAt(0).toUpperCase()}
                        </div>
                        <div className="min-w-0 flex-1">
                            <DialogTitle className="flex items-center gap-2 text-lg">
                                {guest?.full_name || "Guest Profile"}
                                {guest && (
                                    <Badge variant="secondary" className="text-[10px]">
                                        {STATUS_LABEL[guest.status] || guest.status}
                                    </Badge>
                                )}
                            </DialogTitle>
                            <DialogDescription className="text-xs">
                                Review and update guest details — changes save automatically. The QR code is permanent for this lead.
                            </DialogDescription>
                        </div>
                        {saveStatus === "saving" && (
                            <span className="flex items-center gap-1.5 text-xs text-muted-foreground shrink-0">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving…
                            </span>
                        )}
                        {saveStatus === "saved" && (
                            <span className="text-xs text-emerald-600 shrink-0">Saved</span>
                        )}
                    </div>
                </DialogHeader>

                {error && (
                    <div className="mx-6 mt-4 rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</div>
                )}

                {isLoading || !guest ? (
                    <div className="flex h-48 items-center justify-center">
                        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                    </div>
                ) : (
                    <div className="space-y-3 px-6 py-5">
                        {SECTIONS.map((section) => {
                            const open = Boolean(openSections[section.title])
                            return (
                                <div key={section.title} className="overflow-hidden rounded-lg border">
                                    <button
                                        type="button"
                                        className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-muted/40"
                                        aria-expanded={open}
                                        onClick={() =>
                                            setOpenSections((prev) => ({
                                                ...prev,
                                                [section.title]: !prev[section.title],
                                            }))
                                        }
                                    >
                                        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                            {section.title}
                                        </span>
                                        <ChevronDown
                                            className={cn(
                                                "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
                                                open && "rotate-180"
                                            )}
                                        />
                                    </button>
                                    {open && (
                                        <div className="space-y-3 border-t px-3 py-3">
                                            <div className="grid grid-cols-2 gap-3">
                                                {section.fields.map((f) => renderIconField(f, guest))}
                                                {section.title === "Deal details" && (
                                                    <>
                                                        {renderIconField(
                                                            { key: "trade_in", label: "Trade-in", icon: Repeat },
                                                            guest
                                                        )}
                                                        {renderIconField(
                                                            {
                                                                key: "payoff",
                                                                label: "Payoff",
                                                                type: "number",
                                                                icon: DollarSign,
                                                            },
                                                            guest
                                                        )}
                                                        {hasPayoffValue(guest) &&
                                                            renderIconField(
                                                                {
                                                                    key: "payoff_bank",
                                                                    label: "Bank",
                                                                    icon: Landmark,
                                                                },
                                                                guest,
                                                                "col-span-2"
                                                            )}
                                                        {renderIconField(
                                                            {
                                                                key: "miles",
                                                                label: "Miles",
                                                                type: "number",
                                                                icon: Gauge,
                                                            },
                                                            guest
                                                        )}
                                                    </>
                                                )}
                                            </div>
                                            {section.title === "Deal details" && (
                                                <div className="space-y-1.5">
                                                    <Label className="text-xs text-muted-foreground">Notes</Label>
                                                    <Textarea
                                                        rows={2}
                                                        value={guest.notes ?? ""}
                                                        onChange={(e) => setField("notes", e.target.value)}
                                                        placeholder="Anything the showroom team should know…"
                                                    />
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            )
                        })}

                        <div className="space-y-2">
                            <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                <FileText className="h-3.5 w-3.5" /> Documents on file
                            </h3>
                            {documents.length === 0 ? (
                                <p className="rounded-md border border-dashed px-3 py-2.5 text-xs text-muted-foreground">
                                    No documents uploaded yet. Upload them from the lead&apos;s Stips tab.
                                </p>
                            ) : (
                                <div className="flex flex-wrap gap-2">
                                    {documents.map((d) => (
                                        <div key={d.id} className="flex items-center gap-1.5 rounded-md border bg-muted/40 px-2.5 py-1.5 text-xs">
                                            <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                                            <span className="font-medium">{d.category_name}</span>
                                            <span className="text-muted-foreground">· {d.file_name}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        <div className="space-y-2">
                            {canManageCriteria && (
                                <div className="flex justify-end">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        onClick={() => {
                                            handleFinish()
                                            router.push("/settings/eligibility")
                                        }}
                                    >
                                        <SlidersHorizontal className="h-3.5 w-3.5 mr-1.5" />
                                        Manage criteria
                                    </Button>
                                </div>
                            )}
                            <EligibilityPanel
                                entityType="guest"
                                entityId={guest.id}
                                title="Guest Trust Score"
                                onScoreChange={onTrustScoreChange}
                            />
                        </div>

                        {shareUrl && !guest.share_revoked && (
                            <div className="flex flex-col items-center gap-3 rounded-xl border bg-muted/20 p-5">
                                <div className="text-center space-y-1">
                                    {dealershipName && (
                                        <p className="text-xs font-medium text-muted-foreground">{dealershipName}</p>
                                    )}
                                    <p className="text-sm font-semibold">{guest.full_name || "Guest"}</p>
                                    <p className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
                                        <Calendar className="h-3.5 w-3.5 shrink-0" />
                                        {formatDateInDealershipTimezone(appointmentAt, dealershipTimezone || hookTimezone)}
                                        {tzAbbr && ` (${tzAbbr})`}
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    ref={qrContainerRef}
                                    onClick={handleCopyQrImage}
                                    title="Copy QR image"
                                    className="group rounded-lg bg-white p-3 shadow-sm ring-offset-background transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 cursor-copy"
                                >
                                    <QRCode value={shareUrl} size={160} />
                                    <span className="mt-2 block text-[10px] font-medium text-muted-foreground group-hover:text-foreground">
                                        {copyingImage
                                            ? "Copying…"
                                            : copiedImage
                                              ? "QR image copied — paste in WhatsApp"
                                              : "Step 1: Copy QR image"}
                                    </span>
                                </button>
                                <p className="text-xs text-muted-foreground text-center max-w-md">
                                    Two steps: paste the QR image, then paste the message. The profile link in the message is clickable.
                                </p>
                                <div className="flex w-full max-w-md items-center gap-2">
                                    <Input readOnly value={shareUrl} className="text-xs" />
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="icon"
                                        onClick={handleCopyLink}
                                        title="Copy profile link"
                                    >
                                        {copiedLink ? (
                                            <Check className="h-4 w-4 text-emerald-600" />
                                        ) : (
                                            <Copy className="h-4 w-4" />
                                        )}
                                    </Button>
                                </div>
                                <div className="flex flex-wrap items-center justify-center gap-2">
                                    <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        onClick={handleCopyQrImage}
                                        disabled={copyingImage || copyingMessage}
                                    >
                                        {copyingImage ? (
                                            <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                                        ) : copiedImage ? (
                                            <Check className="h-4 w-4 mr-1.5 text-emerald-600" />
                                        ) : (
                                            <Copy className="h-4 w-4 mr-1.5" />
                                        )}
                                        1. Copy QR image
                                    </Button>
                                    <Button
                                        type="button"
                                        size="sm"
                                        className="bg-emerald-600 hover:bg-emerald-700"
                                        onClick={handleCopyMessage}
                                        disabled={copyingImage || copyingMessage}
                                    >
                                        {copyingMessage ? (
                                            <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                                        ) : copiedMessage ? (
                                            <Check className="h-4 w-4 mr-1.5" />
                                        ) : (
                                            <MessageSquareText className="h-4 w-4 mr-1.5" />
                                        )}
                                        {copiedMessage ? "Message copied" : "2. Copy message"}
                                    </Button>
                                    <Button type="button" variant="outline" size="sm" onClick={handleExportQr}>
                                        <Download className="h-4 w-4 mr-1.5" /> Export QR
                                    </Button>
                                    <Button type="button" variant="ghost" size="sm" onClick={handleRevoke}>
                                        <ShieldOff className="h-4 w-4 mr-1.5" /> Revoke link
                                    </Button>
                                </div>
                            </div>
                        )}
                    </div>
                )}

                <DialogFooter className="gap-2 border-t px-6 py-4 sm:gap-2">
                    <Button onClick={handleFinish} disabled={saveStatus === "saving"}>
                        Done
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

import { jsPDF } from "jspdf"
import { domToCanvas } from "modern-screenshot"

export interface CarcamonosPdfOptions {
    /** Container element holding `[data-pdf-section]` blocks to capture */
    container: HTMLElement
    /** Report subtitle shown under the Carcamonos brand header */
    reportTitle: string
    /** Period / date range label */
    dateRangeLabel: string
    /** Optional active filter summary items, e.g. ["Store: Ford", "Assigned to: Everyone"] */
    filterTags?: string[]
    /** Optional slug appended to the file name (e.g. store name) */
    fileSlug?: string
}

function slugify(input: string): string {
    return input
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40)
}

function getEffectiveBgColor(): string {
    if (typeof document === "undefined") return "#ffffff"
    const isDark = document.documentElement.classList.contains("dark")
    if (isDark) return "#09090b"
    return "#ffffff"
}

function drawPageFooter(
    doc: jsPDF,
    pageNumber: number,
    totalPages: number,
    dateRangeLabel: string,
    storeOrFilterSummary: string
) {
    const pageW = doc.internal.pageSize.getWidth()
    const pageH = doc.internal.pageSize.getHeight()
    const margin = 12

    doc.setDrawColor(226, 232, 240)
    doc.setLineWidth(0.3)
    doc.line(margin, pageH - 11, pageW - margin, pageH - 11)

    doc.setFont("helvetica", "bold")
    doc.setFontSize(8)
    doc.setTextColor(15, 23, 42)
    doc.text("Carvamonos", margin, pageH - 6.5)

    doc.setFont("helvetica", "normal")
    doc.setTextColor(100, 116, 139)
    const middleText = storeOrFilterSummary
        ? `${storeOrFilterSummary}  •  ${dateRangeLabel}`
        : dateRangeLabel
    doc.text(middleText, pageW / 2, pageH - 6.5, { align: "center" })

    doc.text(`Page ${pageNumber} of ${totalPages}`, pageW - margin, pageH - 6.5, {
        align: "right",
    })
}

const CARVAMONOS_LOGO_PATH = "/brand/carvamonos-logo.jpg"

interface LoadedLogo {
    dataUrl: string
    aspectRatio: number
}

let cachedLogoPromise: Promise<LoadedLogo | null> | null = null

function loadCarvamonosLogo(): Promise<LoadedLogo | null> {
    if (typeof window === "undefined") return Promise.resolve(null)
    if (cachedLogoPromise) return cachedLogoPromise

    cachedLogoPromise = (async () => {
        try {
            const res = await fetch(CARVAMONOS_LOGO_PATH)
            if (!res.ok) return null
            const blob = await res.blob()
            const dataUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader()
                reader.onloadend = () => resolve(String(reader.result || ""))
                reader.onerror = () => reject(reader.error)
                reader.readAsDataURL(blob)
            })
            if (!dataUrl) return null

            const aspectRatio = await new Promise<number>((resolve) => {
                const img = new Image()
                img.onload = () => {
                    resolve(img.naturalWidth > 0 && img.naturalHeight > 0
                        ? img.naturalWidth / img.naturalHeight
                        : 1024 / 786)
                }
                img.onerror = () => resolve(1024 / 786)
                img.src = dataUrl
            })

            return { dataUrl, aspectRatio }
        } catch {
            return null
        }
    })()

    return cachedLogoPromise
}

function drawHeaderBanner(
    doc: jsPDF,
    reportTitle: string,
    dateRangeLabel: string,
    filterTags: string[],
    logo: LoadedLogo | null
): number {
    const pageW = doc.internal.pageSize.getWidth()
    const margin = 12
    const bannerH = filterTags.length > 0 ? 31 : 25

    // Brand header bar
    doc.setFillColor(15, 23, 42) // slate-900
    doc.roundedRect(margin, margin, pageW - margin * 2, bannerH, 2.5, 2.5, "F")

    // Accent strip on left edge
    doc.setFillColor(37, 99, 235) // blue-600
    doc.roundedRect(margin, margin, 3, bannerH, 1.5, 1.5, "F")

    let textStartX = margin + 8
    if (logo) {
        const padY = 2.5
        const boxH = bannerH - padY * 2
        const imgPad = 1.4
        const imgH = boxH - imgPad * 2
        const imgW = imgH * logo.aspectRatio
        const boxW = imgW + imgPad * 2
        const boxX = margin + 6
        const boxY = margin + padY

        // White rounded badge behind the Carvamonos mascot logo so it pops on the dark header
        doc.setFillColor(255, 255, 255)
        doc.roundedRect(boxX, boxY, boxW, boxH, 2, 2, "F")
        doc.addImage(
            logo.dataUrl,
            "JPEG",
            boxX + imgPad,
            boxY + imgPad,
            imgW,
            imgH,
            undefined,
            "FAST"
        )
        textStartX = boxX + boxW + 5
    }

    // Brand name
    doc.setFont("helvetica", "bold")
    doc.setFontSize(17)
    doc.setTextColor(255, 255, 255)
    doc.text("CARVAMONOS", textStartX, margin + 10.5)

    // Subtitle
    doc.setFont("helvetica", "normal")
    doc.setFontSize(9.5)
    doc.setTextColor(203, 213, 225) // slate-300
    doc.text(reportTitle, textStartX, margin + 16.8)

    // Right side: Date Range & Generated timestamp
    const generatedAt = new Date().toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
    })
    doc.setFont("helvetica", "bold")
    doc.setFontSize(9.5)
    doc.setTextColor(255, 255, 255)
    doc.text(dateRangeLabel, pageW - margin - 6, margin + 10.5, { align: "right" })

    doc.setFont("helvetica", "normal")
    doc.setFontSize(8)
    doc.setTextColor(148, 163, 184) // slate-400
    doc.text(`Generated ${generatedAt}`, pageW - margin - 6, margin + 16.8, { align: "right" })

    // Filter tags row inside banner
    if (filterTags.length > 0) {
        doc.setFont("helvetica", "normal")
        doc.setFontSize(8.2)
        doc.setTextColor(226, 232, 240)
        const summary = filterTags.join("   |   ")
        const maxWidth = pageW - margin - 6 - textStartX
        const truncated = doc.splitTextToSize(summary, maxWidth)[0] ?? summary
        doc.text(truncated, textStartX, margin + 24.5)
    }

    return margin + bannerH + 6
}

/**
 * Exports the rendered Analytics page (cards, charts, heatmap & sold cars map, tables)
 * into a clean, multi-page Carcamonos PDF report.
 */
export async function exportAnalyticsPageToCarcamonosPdf({
    container,
    reportTitle,
    dateRangeLabel,
    filterTags = [],
    fileSlug,
}: CarcamonosPdfOptions): Promise<void> {
    // Allow any pending React/Leaflet/Recharts paints to settle
    await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    )

    const sections = Array.from(
        container.querySelectorAll<HTMLElement>("[data-pdf-section]")
    ).filter((el) => {
        const rect = el.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0
    })

    const targets = sections.length > 0 ? sections : [container]

    const doc = new jsPDF({
        orientation: "landscape",
        unit: "mm",
        format: "a4",
        compress: true,
    })

    const pageW = doc.internal.pageSize.getWidth()
    const pageH = doc.internal.pageSize.getHeight()
    const margin = 12
    const usableW = pageW - margin * 2
    const footerReserve = 14
    const maxY = pageH - footerReserve
    const sectionGap = 5
    const bgColor = getEffectiveBgColor()
    const logo = await loadCarvamonosLogo()

    let cursorY = drawHeaderBanner(doc, reportTitle, dateRangeLabel, filterTags, logo)

    for (const el of targets) {
        let canvas: HTMLCanvasElement
        try {
            canvas = await domToCanvas(el, {
                scale: 2,
                backgroundColor: bgColor,
                fetch: {
                    requestInit: { mode: "cors", credentials: "omit" },
                },
                filter: (node) => {
                    if (node instanceof HTMLElement && node.dataset.pdfHide === "true") {
                        return false
                    }
                    return true
                },
            })
        } catch (err) {
            console.warn("Skipped PDF section due to capture error:", err)
            continue
        }

        if (!canvas || canvas.width === 0 || canvas.height === 0) continue

        // Compute rendered height in mm when scaled to usableW
        const imgHeightMm = (canvas.height * usableW) / canvas.width
        const fullPageContentH = maxY - margin

        if (imgHeightMm <= maxY - cursorY) {
            // Fits on current page
            const imgData = canvas.toDataURL("image/png")
            doc.addImage(imgData, "PNG", margin, cursorY, usableW, imgHeightMm, undefined, "FAST")
            cursorY += imgHeightMm + sectionGap
        } else if (imgHeightMm <= fullPageContentH) {
            // Fits cleanly on a fresh page without splitting
            doc.addPage()
            cursorY = margin
            const imgData = canvas.toDataURL("image/png")
            doc.addImage(imgData, "PNG", margin, cursorY, usableW, imgHeightMm, undefined, "FAST")
            cursorY += imgHeightMm + sectionGap
        } else {
            // Taller than a single page: start fresh if current page is > 40% used, then slice cleanly
            if (cursorY > margin + fullPageContentH * 0.35) {
                doc.addPage()
                cursorY = margin
            }

            const pxPerMm = canvas.width / usableW
            let offsetPx = 0

            while (offsetPx < canvas.height) {
                const availMm = maxY - cursorY
                const sliceHeightPx = Math.min(
                    canvas.height - offsetPx,
                    Math.max(1, Math.floor(availMm * pxPerMm))
                )

                const sliceCanvas = document.createElement("canvas")
                sliceCanvas.width = canvas.width
                sliceCanvas.height = sliceHeightPx
                const ctx = sliceCanvas.getContext("2d")
                if (ctx) {
                    ctx.fillStyle = bgColor
                    ctx.fillRect(0, 0, sliceCanvas.width, sliceCanvas.height)
                    ctx.drawImage(
                        canvas,
                        0,
                        offsetPx,
                        canvas.width,
                        sliceHeightPx,
                        0,
                        0,
                        canvas.width,
                        sliceHeightPx
                    )
                    const sliceHeightMm = sliceHeightPx / pxPerMm
                    const sliceData = sliceCanvas.toDataURL("image/png")
                    doc.addImage(
                        sliceData,
                        "PNG",
                        margin,
                        cursorY,
                        usableW,
                        sliceHeightMm,
                        undefined,
                        "FAST"
                    )
                    cursorY += sliceHeightMm
                }

                offsetPx += sliceHeightPx
                if (offsetPx < canvas.height) {
                    doc.addPage()
                    cursorY = margin
                }
            }
            cursorY += sectionGap
        }
    }

    const totalPages = doc.getNumberOfPages()
    const footerFilterSummary = filterTags.slice(0, 2).join(" • ")
    for (let p = 1; p <= totalPages; p++) {
        doc.setPage(p)
        drawPageFooter(doc, p, totalPages, dateRangeLabel, footerFilterSummary)
    }

    const dateStamp = new Date().toISOString().slice(0, 10)
    const slugPart = fileSlug ? `-${slugify(fileSlug)}` : ""
    doc.save(`Carvamonos-Analytics-Report${slugPart}-${dateStamp}.pdf`)
}

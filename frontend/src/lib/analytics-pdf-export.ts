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
    doc.text("Carcamonos", margin, pageH - 6.5)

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

function drawHeaderBanner(
    doc: jsPDF,
    reportTitle: string,
    dateRangeLabel: string,
    filterTags: string[]
): number {
    const pageW = doc.internal.pageSize.getWidth()
    const margin = 12
    const bannerH = filterTags.length > 0 ? 28 : 22

    // Brand header bar
    doc.setFillColor(15, 23, 42) // slate-900
    doc.roundedRect(margin, margin, pageW - margin * 2, bannerH, 2.5, 2.5, "F")

    // Accent strip on left edge
    doc.setFillColor(37, 99, 235) // blue-600
    doc.roundedRect(margin, margin, 3, bannerH, 1.5, 1.5, "F")

    // Brand name
    doc.setFont("helvetica", "bold")
    doc.setFontSize(17)
    doc.setTextColor(255, 255, 255)
    doc.text("CARCAMONOS", margin + 8, margin + 9.5)

    // Subtitle
    doc.setFont("helvetica", "normal")
    doc.setFontSize(9.5)
    doc.setTextColor(203, 213, 225) // slate-300
    doc.text(reportTitle, margin + 8, margin + 15.5)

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
    doc.text(dateRangeLabel, pageW - margin - 6, margin + 9.5, { align: "right" })

    doc.setFont("helvetica", "normal")
    doc.setFontSize(8)
    doc.setTextColor(148, 163, 184) // slate-400
    doc.text(`Generated ${generatedAt}`, pageW - margin - 6, margin + 15.5, { align: "right" })

    // Filter tags row inside banner
    if (filterTags.length > 0) {
        doc.setFont("helvetica", "normal")
        doc.setFontSize(8.2)
        doc.setTextColor(226, 232, 240)
        const summary = filterTags.join("   |   ")
        const maxWidth = pageW - margin * 2 - 14
        const truncated = doc.splitTextToSize(summary, maxWidth)[0] ?? summary
        doc.text(truncated, margin + 8, margin + 23)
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

    let cursorY = drawHeaderBanner(doc, reportTitle, dateRangeLabel, filterTags)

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
    doc.save(`Carcamonos-Analytics-Report${slugPart}-${dateStamp}.pdf`)
}

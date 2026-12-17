# Thermal receipt printing (Version 1.0.2 feature)

Open the existing receipt or acknowledgment preview. Choose **58 mm** or **80 mm** under Thermal paper and use **Print Thermal**. **Print A4** uses the existing full-size receipt layout. The thermal preference is local to this browser profile/origin and contains only the paper choice. Blocked browser storage falls back to 80 mm without preventing printing.

Install the printer manufacturer's compatible Windows driver on each reception workstation. Browser printing uses the workstation's selected printer, including when the application is hosted on another computer. No server-side printer service, silent printing, ESC/POS integration or additional client application is used.

In the browser print dialog select the matching driver paper size, 100% scale, and disable browser headers/footers for thermal output. The application uses 54 mm / 76 mm content widths with 2 mm page margins and wrapping; hardware with a smaller printable area may need the driver's correct supported roll profile and fit settings. Roll length/cutting and minimum printable margins depend on the Windows driver. Do not select A4 as the thermal printer's roll profile. CSS `@page size: auto` respects the selected printer paper; CSS does not support a fixed-width/automatic-height pair ([CSS Paged Media](https://www.w3.org/TR/css-page-3/#page-size-prop)).

Both buttons re-fetch the current authorized document before invoking standard browser printing. A pending payment prints only a clearly marked acknowledgment, not an official verified receipt. A currently voided document retains the existing prominent VOIDED designation. Existing receipt permissions, verification, stale-response guards and one-shot print authorization remain in place. Reprinting and canceling the browser print dialog do not create payments, receipts or accounting entries. Print attempts may retain the application's existing access audit behavior.

Close/Back in the browser print dialog cancels the physical print. The application cannot detect paper output, cancellation, cutter behavior or printer success through standard browser printing. No claim of physical printer compatibility is made from automated layout checks. Before reception rollout, test both roll widths on actual Windows drivers/printers, long names/references, verified receipts, pending acknowledgments, voided reprints, cancellation and A4.

No database migration, backend change, dependency upgrade, NSIS change or operational deployment is included.

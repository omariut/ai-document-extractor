// Fake extraction results for `pnpm db:demo` (dev only). parsedText is the v1
// text of each fixture PDF (pypdf output, pasted in because there is no parser
// yet). Every value's evidence is a real quote from that text; demo.ts checks it.

export type DemoField =
  | { fieldKey: string; value: string; evidence: string }
  | { fieldKey: string; gap: "evidence_not_in_text"; evidence: string }
  | { fieldKey: string; gap: "not_found" };

export interface DemoDocument {
  parsedText: string;
  fields: DemoField[];
}

/** Keyed by documents.external_id (fixtures/documents.json). */
export const DEMO_DOCUMENTS: Record<string, DemoDocument> = {
  "doc-invoice-001": {
    parsedText: `MERIDIAN OFFICE SUPPLIES LLC
482 Commerce Way, Suite 210
Eastport, CA 94702
INVOICE
Invoice Number: INV-2025-0847
Issue Date: 2025-09-14
Due Date: 2025-10-14
Payment Terms: Net 30
Bill To:
Lomi Labs Inc.
900 Mission Street, Floor 5
San Francisco, CA 94103
Description                              Qty     Unit Price      Amount
----------------------------------------------------------------------
Standing desk, model SD-400               4        $589.00    $2,356.00
Ergonomic chair, model EC-220             4        $412.50    $1,650.00
Monitor arm, dual, model MA-2             6         $89.00      $534.00
Delivery and assembly                     1        $275.00      $275.00
----------------------------------------------------------------------
                                              Subtotal:       $4,815.00
                                              Sales Tax (8.625%): $415.29
                                              Total Due:      $5,230.29
Please reference the invoice number on all payments.
Payments by ACH to the account on file. A late fee of 1.5% per month
applies to balances outstanding past the due date.`,
    fields: [
      { fieldKey: "invoice_number", value: "INV-2025-0847", evidence: "Invoice Number: INV-2025-0847" },
      { fieldKey: "issue_date", value: "2025-09-14", evidence: "Issue Date: 2025-09-14" },
      { fieldKey: "due_date", value: "2025-10-14", evidence: "Due Date: 2025-10-14" },
      { fieldKey: "vendor_name", value: "Meridian Office Supplies LLC", evidence: "MERIDIAN OFFICE SUPPLIES LLC" },
      { fieldKey: "total_amount", value: "$5,230.29", evidence: "Total Due: $5,230.29" },
    ],
  },
  "doc-lease-001": {
    parsedText: `RESIDENTIAL LEASE AGREEMENT (EXCERPT)
Premises: 1200 Harbor Street, Unit 4B, Eastport, CA 94701
1. PARTIES. This Lease Agreement is entered into between Harborview
Residential LP ("Landlord") and Dana Okafor ("Tenant").
2. TERM. The initial term of this Lease shall be twenty-four (24)
months, commencing on March 1, 2025 and ending on February 28, 2027,
unless terminated earlier in accordance with this Agreement.
3. RENT. Tenant shall pay Landlord monthly rent of $2,350.00, due on
the first day of each calendar month. Rent received after the fifth
day of the month is subject to a late charge of $75.00.
4. SECURITY DEPOSIT. Upon execution of this Agreement, Tenant shall
deposit with Landlord the sum of $3,525.00 as a security deposit,
to be held and disbursed in accordance with applicable law.
5. UTILITIES. Tenant is responsible for electricity, gas, and
internet service. Landlord pays for water, sewer, and refuse
collection.
6. OCCUPANCY. The Premises shall be occupied solely by Tenant and
one additional registered occupant. Subletting requires Landlord's
prior written consent.`,
    fields: [
      { fieldKey: "tenant_name", value: "Dana Okafor", evidence: 'Dana Okafor ("Tenant")' },
      { fieldKey: "monthly_rent", value: "$2,350.00", evidence: "monthly rent of $2,350.00" },
      { fieldKey: "security_deposit", value: "$3,525.00", evidence: "the sum of $3,525.00 as a security deposit" },
      // Paraphrased quote: the PDF says "commencing on March 1, 2025", so this is rejected.
      { fieldKey: "lease_start", gap: "evidence_not_in_text", evidence: "commencing March 1, 2025" },
      // Crosses a line break in the PDF text; matches only after whitespace collapsing.
      { fieldKey: "term_months", value: "24", evidence: "twenty-four (24) months" },
    ],
  },
  "doc-report-001": {
    parsedText: `EASTPORT RENTAL MARKET REPORT (EXCERPT)
Prepared by Shoreline Market Analytics
Reporting Period: Q3 2025
Market Area: Eastport-Harborview Submarket
MARKET OVERVIEW
The Eastport-Harborview Submarket continued to tighten through the
third quarter. The overall vacancy rate declined to 4.2%, down from
4.9% in the prior quarter, driven by steady absorption of the two
projects delivered in late 2024 and no new completions this quarter.
Average asking rent for a one-bedroom unit reached $1,985 per month,
a year-over-year increase of 3.8%. Two-bedroom units averaged $2,540
per month over the same period. Concessions remain limited to
select lease-ups, with most stabilized properties offering none.
SUPPLY
No new units were delivered in Q3. One project of 96 units at
Dockside Commons remains under construction, with completion
expected in Q2 2026. No additional projects have broken ground
this year, suggesting constrained supply through at least 2027.
OUTLOOK
Shoreline Market Analytics expects vacancy to remain below 5%
through the next four quarters, with rent growth moderating toward
3% as affordability pressure builds at the upper end of the market.`,
    fields: [
      { fieldKey: "report_quarter", value: "Q3 2025", evidence: "Reporting Period: Q3 2025" },
      { fieldKey: "market_area", value: "Eastport-Harborview Submarket", evidence: "Market Area: Eastport-Harborview Submarket" },
      { fieldKey: "vacancy_rate", value: "4.2%", evidence: "The overall vacancy rate declined to 4.2%" },
      { fieldKey: "average_rent_1br", value: "$1,985", evidence: "one-bedroom unit reached $1,985 per month" },
      { fieldKey: "year_over_year_rent_growth", value: "3.8%", evidence: "a year-over-year increase of 3.8%" },
      // The report never mentions household income.
      { fieldKey: "median_household_income", gap: "not_found" },
    ],
  },
};

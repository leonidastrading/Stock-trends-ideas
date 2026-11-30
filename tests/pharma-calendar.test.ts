import { describe, expect, it } from "vitest";
import { arrangeFdaEvents, movedTo, outcomeKind, parseWhen, trialReadouts, type FdaEvent } from "../lib/sources/pharma";
import { mentionsCompany } from "../lib/scout/company-match";

const ev = (o: Partial<FdaEvent>): FdaEvent => ({ company: "Co", symbol: "AAA", otherSymbols: [], drug: "drug", when: "", date: null, month: null, event: "FDA decision", outcome: "Pending", status: "", note: "", detailUrl: null, ...o });

describe("loose FDA dates", () => {
  it("files 'Late Q1 2027' in March 2027, not December", () => {
    expect(parseWhen("Late Q1 2027")).toEqual({ date: null, month: "2027-03" });
    expect(parseWhen("Early Q4 2026").month).toBe("2026-10");
    expect(parseWhen("Mid-Q2 2027").month).toBe("2027-05");
    expect(parseWhen("Mid 2027").month).toBe("2027-06");
    expect(parseWhen("2H 2026").month).toBe("2026-12");
    expect(parseWhen("02/28/2027")).toEqual({ date: "2027-02-28", month: "2027-02" });
  });
});

describe("decided and moved decisions", () => {
  it("reads the outcome", () => {
    expect(outcomeKind("Pending")).toBe("pending");
    expect(outcomeKind("FDA approved Wilserdly (giredestrant) ... on Nov 16, 2026")).toBe("decided");
    expect(outcomeKind("On Sep.11, 2026, the FDA notified the company that it is extending the decision date by 3 months to March 3, 2027.")).toBe("moved");
    expect(movedTo("extending the decision date by 3 months to May 12, 2027")).toBe("2027-05-12");
    expect(movedTo("pushing the PDUFA target action date from Nov. 30, 2026, to no later than Feb. 28, 2027.")).toBe("2027-02-28");
  });
  it("counts only pending decisions as upcoming; a moved one sits at its new date, once", () => {
    const today = "2026-11-30";
    const { upcoming, settled } = arrangeFdaEvents([
      ev({ symbol: "RHHBY", drug: "Giredestrant", date: "2026-12-18", outcome: "FDA approves Wilserdly on Nov 16, 2026" }),
      ev({ symbol: "EXEL", drug: "Zanzalintinib", date: "2026-12-03", outcome: "the FDA notified the company that it is extending the decision date by 3 months to March 3, 2027." }),
      ev({ symbol: "EXEL", drug: "Zanzalintinib", date: "2027-03-03" }),
      ev({ symbol: "BLTE", drug: "Tinlarebant", date: "2027-02-12", outcome: "On Nov.20, 2026, the FDA notified the company that it is extending the decision date by 3 months to May 12, 2027" }),
      ev({ symbol: "PRAX", drug: "Relutrigine", date: "2026-12-27" }),
      ev({ symbol: "OLD", drug: "x", date: "2026-11-10" }),
    ], today);
    expect(upcoming.map((e) => `${e.symbol} ${e.date}`)).toEqual(["PRAX 2026-12-27", "EXEL 2027-03-03", "BLTE 2027-05-12"]);
    expect(settled.map((e) => e.symbol)).toEqual(["RHHBY"]);
  });
});

describe("finished trials keep their results flag", () => {
  it("reads hasResults", () => {
    const study = { hasResults: false, protocolSection: { identificationModule: { nctId: "NCT06050122", briefTitle: "Patidegib" }, statusModule: { primaryCompletionDateStruct: { date: "2026-08-20" } }, sponsorCollaboratorsModule: { leadSponsor: { name: "Sol-Gel Technologies, Ltd." } } } };
    const [t] = trialReadouts([study], () => "SLGL");
    expect(t).toMatchObject({ symbol: "SLGL", completion: "2026-08-20", hasResults: false });
  });
});

describe("company names in petitions", () => {
  it("does not match an oil fund to 'United States Department of Agriculture'", () => {
    const text = "Requests that the FDA initiate joint rulemaking with the United States Department of Agriculture Food Safety and Inspection Service";
    expect(mentionsCompany(text, "United States Oil Fund, LP")).toBe(false);
    expect(mentionsCompany(text, "United States Brent Oil Fund, LP")).toBe(false);
    expect(mentionsCompany("a petition about the United States Oil Fund", "United States Oil Fund, LP")).toBe(true);
  });
});

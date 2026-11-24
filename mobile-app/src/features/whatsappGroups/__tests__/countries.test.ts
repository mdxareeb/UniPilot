import {
  COUNTRIES,
  countryForDial,
  defaultCountryCode,
  findCountry,
  searchCountries,
} from "../countries";

describe("country dialling codes", () => {
  it("covers the ISO list with unique codes and numeric dial codes", () => {
    expect(COUNTRIES.length).toBeGreaterThan(200);
    const codes = new Set(COUNTRIES.map((country) => country.code));
    expect(codes.size).toBe(COUNTRIES.length);
    for (const country of COUNTRIES) {
      expect(country.code).toMatch(/^[A-Z]{2}$/);
      expect(country.dial).toMatch(/^\d{1,4}$/);
      expect(country.name.trim()).not.toBe("");
    }
  });

  it("finds India and the shared dial codes by ISO", () => {
    expect(findCountry("in")).toMatchObject({
      code: "IN",
      name: "India",
      dial: "91",
    });
    expect(findCountry("GB")).toMatchObject({ name: "United Kingdom", dial: "44" });
    expect(findCountry("ZZ")).toBeNull();
    expect(countryForDial("+91")?.code).toBe("IN");
    expect(countryForDial("not-a-code")).toBeNull();
  });

  it("searches by name, ISO and dial code with accent folding", () => {
    expect(searchCountries("india").map((country) => country.code)).toContain("IN");
    expect(searchCountries("+91").map((country) => country.code)).toContain("IN");
    expect(searchCountries("curacao").map((country) => country.code)).toContain("CW");
    expect(searchCountries("  ").length).toBe(COUNTRIES.length);
    expect(searchCountries("no such place")).toEqual([]);
  });

  it("defaults from timezone/locale and falls back to India", () => {
    expect(defaultCountryCode("en-US", "Asia/Kolkata")).toBe("IN");
    expect(defaultCountryCode("en-GB", "Europe/London")).toBe("GB");
    expect(defaultCountryCode("en-US", "America/New_York")).toBe("US");
    expect(defaultCountryCode("en-IN")).toBe("IN");
    expect(defaultCountryCode("pt-BR")).toBe("BR");
    expect(defaultCountryCode("en_US")).toBe("US");
    expect(defaultCountryCode("zh-Hant-TW")).toBe("TW");
    expect(defaultCountryCode("fr")).toBe("IN");
    expect(defaultCountryCode(null)).toBe("IN");
  });
});

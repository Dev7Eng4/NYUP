import { techCompany } from './data/tech-company.ts';

/** Chuyển value sang triệu và format với dấu phân cách (vd: 43351000000 -> "43.351") */
function formatMillions(value) {
  const millions = value / 1_000_000;
  return millions.toLocaleString('de-DE', { maximumFractionDigits: 3, minimumFractionDigits: 0 });
}

/**
 * Tạo mảng top 15 công ty theo value của từng năm từ techCompany.
 * Mỗi năm được sắp xếp theo value giảm dần, lấy 15 cao nhất.
 */
export function getTop15ByYear(companies, topN = 15) {
  const byYear = new Map();

  for (const company of companies) {
    for (const { year, value } of company.data) {
      if (!byYear.has(year)) byYear.set(year, []);
      byYear.get(year).push({ name: company.name, value });
    }
  }

  return Array.from(byYear.entries())
    .sort(([a], [b]) => (Number(a) || 0) - (Number(b) || 0))
    .map(([year, entries]) => {
      const top15 = entries
        .sort((a, b) => b.value - a.value)
        .slice(0, topN)
        .map((e, i) => ({ name: e.name, value: e.value, rank: i + 1 }));
      const minRaw = top15.length > 0 ? Math.min(...top15.map(e => e.value)) : 0;
      const minValue =
        minRaw > 0
          ? (minRaw / 1_000_000).toLocaleString('de-DE', { maximumFractionDigits: 3 })
          : '0';
      return { year, top15, minValue, totalItems: top15.length };
    });
}

const result = getTop15ByYear(techCompany, 15);
console.log(result);

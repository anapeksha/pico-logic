<!-- Use an unscoped Conventional Commit-style title, e.g. "fix: recover configuration reads". No "fix(ui):" scopes. -->

## Summary

<!-- What changed, and why? Keep this PR focused on one logical change. -->

-

## Related issue

<!-- Link an issue if applicable, e.g. "Closes #123". -->

## Validation

<!-- List the commands you ran and their results. Explain anything not run. Distinguish host tests, development mocks, and physical-board checks. -->

-

## Hardware or UI evidence

<!-- If relevant: board/firmware/browser versions, safe wiring, rate/count/trigger settings, screenshots, and observed results. Otherwise write N/A. Review captures and screenshots for sensitive information before sharing. -->

## Compatibility and risks

<!-- Note protocol, saved-settings, flash-layout, wiring, or dependency changes. Explain migration/recovery needs and remaining limitations. Otherwise write None. -->

## Checklist

- [ ] The change is focused, with relevant tests and documentation updated.
- [ ] Applicable formatting, typecheck, lint, test, and build checks pass; omissions are explained above.
- [ ] Test evidence does not claim hardware timing, continuous streaming, or performance that was not measured.
- [ ] No private Wi-Fi credentials, diagnostic ELFs/UF2s, local configuration, or generated build artifacts are included.
- [ ] Required third-party notices are preserved.
- [ ] Engineering guidance stays in `AGENTS.md` or relevant source comments; the deleted `docs/` directory is not recreated.

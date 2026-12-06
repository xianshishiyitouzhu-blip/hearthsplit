// Package splits provides deterministic, overflow-safe, zero-dust basis-point
// payout math, dispute-split conservation, CSV parsing, and Markdown display
// helpers for Gno.land escrow and revenue-splitting realms.
package splits

import (
	"errors"
	"strconv"
	"strings"
)

const (
	// TotalBps is 100.00% expressed in basis points (1 bp = 0.01%).
	TotalBps int64 = 10000

	// MaxRecipients caps a single split roster to guarantee bounded gas costs.
	MaxRecipients = 64

	// UgnotPerGnot is the number of micro-GNOT in 1 GNOT.
	UgnotPerGnot int64 = 1000000
)

var (
	ErrEmptyRecipients     = errors.New("splits: at least one recipient is required")
	ErrTooManyRecipients   = errors.New("splits: recipient count exceeds maximum (64)")
	ErrInvalidAddress      = errors.New("splits: invalid recipient address")
	ErrDuplicateAddress    = errors.New("splits: duplicate recipient address")
	ErrNonPositiveBps      = errors.New("splits: recipient bps must be positive")
	ErrBpsSumMismatch      = errors.New("splits: recipient bps must sum to 10000")
	ErrNegativeAmount      = errors.New("splits: amount must be non-negative")
	ErrInvalidDisputeBps   = errors.New("splits: refundFunderBps must be between 0 and 10000")
	ErrCSVLengthMismatch   = errors.New("splits: addresses and bps CSV lengths must match")
	ErrInvalidBpsValue     = errors.New("splits: invalid integer bps value")
)

// Recipient describes one share holder in a basis-point payout split.
type Recipient struct {
	Address address
	Bps     int64
	Role    string
}

// Allocation represents the exact integer ugnot payout computed for one recipient.
type Allocation struct {
	Address address
	Amount  int64
	Bps     int64
	Role    string
}

// ValidateRecipients verifies that a split roster is non-empty, bounded,
// deduplicated, contains only valid addresses and positive basis points,
// and sums to exactly TotalBps (10,000).
func ValidateRecipients(recipients []Recipient) error {
	if len(recipients) == 0 {
		return ErrEmptyRecipients
	}
	if len(recipients) > MaxRecipients {
		return ErrTooManyRecipients
	}

	seen := make(map[string]struct{}, len(recipients))
	var sum int64
	for _, r := range recipients {
		if !r.Address.IsValid() {
			return ErrInvalidAddress
		}
		key := r.Address.String()
		if _, exists := seen[key]; exists {
			return ErrDuplicateAddress
		}
		seen[key] = struct{}{}

		if r.Bps <= 0 {
			return ErrNonPositiveBps
		}
		sum += r.Bps
		if sum > TotalBps {
			return ErrBpsSumMismatch
		}
	}
	if sum != TotalBps {
		return ErrBpsSumMismatch
	}
	return nil
}

// ComputeSplits splits total (in ugnot) across recipients using overflow-safe
// integer arithmetic and Hamilton's largest-remainder method.
//
// Invariants guaranteed for every valid input:
//   - sum(alloc[i].Amount) == total (strict conservation, zero dust loss)
//   - no int64 multiplication overflow even when total == math.MaxInt64
//   - deterministic tie-breaking: larger remainder -> larger bps -> earlier index
func ComputeSplits(total int64, recipients []Recipient) ([]Allocation, error) {
	if total < 0 {
		return nil, ErrNegativeAmount
	}
	if err := ValidateRecipients(recipients); err != nil {
		return nil, err
	}

	n := len(recipients)
	allocs := make([]Allocation, n)
	if total == 0 {
		for i, r := range recipients {
			allocs[i] = Allocation{
				Address: r.Address,
				Amount:  0,
				Bps:     r.Bps,
				Role:    r.Role,
			}
		}
		return allocs, nil
	}

	// Decompose total = q*10000 + remTotal so (remTotal * bps) <= 1e8,
	// preventing int64 overflow for all total up to math.MaxInt64.
	q := total / TotalBps
	remTotal := total % TotalBps

	remainders := make([]int64, n)
	var allocated int64
	for i, r := range recipients {
		remProd := remTotal * r.Bps
		base := q*r.Bps + remProd/TotalBps
		rem := remProd % TotalBps

		allocs[i] = Allocation{
			Address: r.Address,
			Amount:  base,
			Bps:     r.Bps,
			Role:    r.Role,
		}
		remainders[i] = rem
		allocated += base
	}

	leftover := total - allocated
	if leftover > 0 {
		// Select the top `leftover` indices by (remainder desc, bps desc, index asc).
		order := make([]int, n)
		for i := 0; i < n; i++ {
			order[i] = i
		}
		// Insertion sort is deterministic and optimal for n <= 64.
		for i := 1; i < n; i++ {
			idx := order[i]
			j := i - 1
			for j >= 0 && comesBefore(idx, order[j], remainders, recipients) {
				order[j+1] = order[j]
				j--
			}
			order[j+1] = idx
		}

		for k := int64(0); k < leftover; k++ {
			target := order[int(k)]
			allocs[target].Amount++
		}
	}

	return allocs, nil
}

func comesBefore(a, b int, remainders []int64, recipients []Recipient) bool {
	if remainders[a] != remainders[b] {
		return remainders[a] > remainders[b]
	}
	if recipients[a].Bps != recipients[b].Bps {
		return recipients[a].Bps > recipients[b].Bps
	}
	return a < b
}

// ComputeDisputeSplit divides an escrowed milestone amount between a funder
// refund (refundFunderBps / 10000) and the contributor split roster, strictly
// conserving funderRefund + sum(contributorAllocs) == total.
func ComputeDisputeSplit(total int64, refundFunderBps int64, recipients []Recipient) (int64, []Allocation, error) {
	if total < 0 {
		return 0, nil, ErrNegativeAmount
	}
	if refundFunderBps < 0 || refundFunderBps > TotalBps {
		return 0, nil, ErrInvalidDisputeBps
	}
	if err := ValidateRecipients(recipients); err != nil {
		return 0, nil, err
	}

	var funderRefund int64
	if refundFunderBps == TotalBps {
		funderRefund = total
	} else if refundFunderBps > 0 {
		q := total / TotalBps
		rem := total % TotalBps
		funderRefund = q*refundFunderBps + (rem*refundFunderBps)/TotalBps
	}

	contributorPool := total - funderRefund
	allocs, err := ComputeSplits(contributorPool, recipients)
	if err != nil {
		return 0, nil, err
	}
	return funderRefund, allocs, nil
}

// ParseRecipientsCSV parses comma-separated CLI/txlink arguments into a
// validated slice of Recipients. rolesCSV may be empty or shorter than addrsCSV;
// missing roles default to "contributor".
func ParseRecipientsCSV(addrsCSV, bpsCSV, rolesCSV string) ([]Recipient, error) {
	rawAddrs := splitNonEmptyCSV(addrsCSV)
	rawBps := splitNonEmptyCSV(bpsCSV)
	if len(rawAddrs) == 0 {
		return nil, ErrEmptyRecipients
	}
	if len(rawAddrs) != len(rawBps) {
		return nil, ErrCSVLengthMismatch
	}

	var rawRoles []string
	if strings.TrimSpace(rolesCSV) != "" {
		rawRoles = strings.Split(rolesCSV, ",")
	}

	recipients := make([]Recipient, len(rawAddrs))
	for i := range rawAddrs {
		addr := address(rawAddrs[i])
		bpsVal, err := strconv.ParseInt(rawBps[i], 10, 64)
		if err != nil {
			return nil, ErrInvalidBpsValue
		}
		role := "contributor"
		if i < len(rawRoles) {
			trimmed := strings.TrimSpace(rawRoles[i])
			if trimmed != "" {
				role = trimmed
			}
		}
		recipients[i] = Recipient{
			Address: addr,
			Bps:     bpsVal,
			Role:    role,
		}
	}

	if err := ValidateRecipients(recipients); err != nil {
		return nil, err
	}
	return recipients, nil
}

func splitNonEmptyCSV(csv string) []string {
	trimmed := strings.TrimSpace(csv)
	if trimmed == "" {
		return nil
	}
	parts := strings.Split(trimmed, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		s := strings.TrimSpace(p)
		if s != "" {
			out = append(out, s)
		}
	}
	return out
}

// FormatUGNOT formats a micro-GNOT integer into a fixed 6-decimal GNOT display string.
func FormatUGNOT(ugnot int64) string {
	neg := ugnot < 0
	var whole, frac uint64
	if neg {
		// Handle math.MinInt64 safely without negation overflow.
		mag := uint64(-(ugnot + 1)) + 1
		whole = mag / uint64(UgnotPerGnot)
		frac = mag % uint64(UgnotPerGnot)
	} else {
		mag := uint64(ugnot)
		whole = mag / uint64(UgnotPerGnot)
		frac = mag % uint64(UgnotPerGnot)
	}

	fracStr := strconv.FormatUint(frac, 10)
	for len(fracStr) < 6 {
		fracStr = "0" + fracStr
	}

	prefix := ""
	if neg {
		prefix = "-"
	}
	return prefix + strconv.FormatUint(whole, 10) + "." + fracStr + " GNOT"
}

// FormatBps formats basis points as a 2-decimal percentage string (e.g. 3333 -> "33.33%").
func FormatBps(bps int64) string {
	neg := bps < 0
	v := bps
	if neg {
		v = -v
	}
	whole := v / 100
	frac := v % 100
	fracStr := strconv.FormatInt(frac, 10)
	if len(fracStr) < 2 {
		fracStr = "0" + fracStr
	}
	prefix := ""
	if neg {
		prefix = "-"
	}
	return prefix + strconv.FormatInt(whole, 10) + "." + fracStr + "%"
}

// ProgressBar renders a deterministic Markdown-safe ASCII/Unicode progress bar.
func ProgressBar(completed, total, width int) string {
	if width <= 0 {
		width = 10
	}
	if total <= 0 {
		return "[" + strings.Repeat("░", width) + "] 0%"
	}
	if completed < 0 {
		completed = 0
	}
	if completed > total {
		completed = total
	}
	filled := (completed * width) / total
	pct := (completed * 100) / total
	return "[" + strings.Repeat("█", filled) + strings.Repeat("░", width-filled) + "] " + strconv.Itoa(pct) + "%"
}

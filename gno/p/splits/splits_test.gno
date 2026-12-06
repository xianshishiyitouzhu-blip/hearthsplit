package splits

import (
	"math"
	"testing"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/p/nt/urequire/v0"
)

func TestComputeSplitsZeroDustConservation(t *testing.T) {
	alice := testutils.TestAddress("alice")
	bob := testutils.TestAddress("bob")
	carol := testutils.TestAddress("carol")

	roster := []Recipient{
		{Address: alice, Bps: 3334, Role: "lead"},
		{Address: bob, Bps: 3333, Role: "backend"},
		{Address: carol, Bps: 3333, Role: "frontend"},
	}

	// Prime amounts, dust amounts, and large totals must conserve 100% of ugnot.
	testTotals := []int64{0, 1, 2, 3, 7, 100, 9999, 10000, 1000001, 123456789, math.MaxInt64}
	for _, total := range testTotals {
		allocs, err := ComputeSplits(total, roster)
		urequire.NoError(t, err)
		urequire.Equal(t, 3, len(allocs))

		var sum int64
		for _, a := range allocs {
			uassert.True(t, a.Amount >= 0)
			sum += a.Amount
		}
		uassert.Equal(t, total, sum)
	}

	// Verify exact Hamilton remainder behavior for 1 ugnot: alice (3334 bps) wins tie.
	oneAlloc, err := ComputeSplits(1, roster)
	urequire.NoError(t, err)
	uassert.Equal(t, int64(1), oneAlloc[0].Amount)
	uassert.Equal(t, int64(0), oneAlloc[1].Amount)
	uassert.Equal(t, int64(0), oneAlloc[2].Amount)

	// Verify exact split for 100 ugnot: 33.34 / 33.33 / 33.33 -> 34 / 33 / 33.
	hundredAlloc, err := ComputeSplits(100, roster)
	urequire.NoError(t, err)
	uassert.Equal(t, int64(34), hundredAlloc[0].Amount)
	uassert.Equal(t, int64(33), hundredAlloc[1].Amount)
	uassert.Equal(t, int64(33), hundredAlloc[2].Amount)
}

func TestComputeDisputeSplitConservation(t *testing.T) {
	alice := testutils.TestAddress("alice")
	bob := testutils.TestAddress("bob")
	roster := []Recipient{
		{Address: alice, Bps: 7000, Role: "builder"},
		{Address: bob, Bps: 3000, Role: "auditor"},
	}

	// 0% refund -> 100% contributors
	refund, allocs, err := ComputeDisputeSplit(5000003, 0, roster)
	urequire.NoError(t, err)
	uassert.Equal(t, int64(0), refund)
	uassert.Equal(t, int64(5000003), allocs[0].Amount+allocs[1].Amount)

	// 100% refund -> 0% contributors
	refund, allocs, err = ComputeDisputeSplit(5000003, TotalBps, roster)
	urequire.NoError(t, err)
	uassert.Equal(t, int64(5000003), refund)
	uassert.Equal(t, int64(0), allocs[0].Amount+allocs[1].Amount)

	// 35.55% refund -> strict conservation
	refund, allocs, err = ComputeDisputeSplit(5000003, 3555, roster)
	urequire.NoError(t, err)
	uassert.Equal(t, int64(5000003), refund+allocs[0].Amount+allocs[1].Amount)

	// Out-of-range dispute bps rejected
	_, _, err = ComputeDisputeSplit(1000, -1, roster)
	uassert.ErrorIs(t, err, ErrInvalidDisputeBps)
	_, _, err = ComputeDisputeSplit(1000, 10001, roster)
	uassert.ErrorIs(t, err, ErrInvalidDisputeBps)
}

func TestValidateRecipientsErrors(t *testing.T) {
	alice := testutils.TestAddress("alice")
	bob := testutils.TestAddress("bob")

	uassert.ErrorIs(t, ValidateRecipients(nil), ErrEmptyRecipients)
	uassert.ErrorIs(t, ValidateRecipients([]Recipient{{Address: address("invalid"), Bps: 10000}}), ErrInvalidAddress)
	uassert.ErrorIs(t, ValidateRecipients([]Recipient{
		{Address: alice, Bps: 5000},
		{Address: alice, Bps: 5000},
	}), ErrDuplicateAddress)
	uassert.ErrorIs(t, ValidateRecipients([]Recipient{
		{Address: alice, Bps: 10000},
		{Address: bob, Bps: 0},
	}), ErrNonPositiveBps)
	uassert.ErrorIs(t, ValidateRecipients([]Recipient{
		{Address: alice, Bps: 6000},
		{Address: bob, Bps: 3999},
	}), ErrBpsSumMismatch)
	uassert.ErrorIs(t, ValidateRecipients([]Recipient{
		{Address: alice, Bps: 6000},
		{Address: bob, Bps: 4001},
	}), ErrBpsSumMismatch)
}

func TestParseRecipientsCSV(t *testing.T) {
	alice := testutils.TestAddress("alice")
	bob := testutils.TestAddress("bob")

	csvAddrs := alice.String() + " , " + bob.String()
	roster, err := ParseRecipientsCSV(csvAddrs, "6500, 3500", "protocol, ")
	urequire.NoError(t, err)
	urequire.Equal(t, 2, len(roster))
	uassert.Equal(t, alice, roster[0].Address)
	uassert.Equal(t, int64(6500), roster[0].Bps)
	uassert.Equal(t, "protocol", roster[0].Role)
	uassert.Equal(t, "contributor", roster[1].Role)

	_, err = ParseRecipientsCSV(alice.String(), "5000,5000", "")
	uassert.ErrorIs(t, err, ErrCSVLengthMismatch)

	_, err = ParseRecipientsCSV(alice.String(), "notanumber", "")
	uassert.ErrorIs(t, err, ErrInvalidBpsValue)
}

func TestFormatHelpers(t *testing.T) {
	uassert.Equal(t, "0.000000 GNOT", FormatUGNOT(0))
	uassert.Equal(t, "0.000050 GNOT", FormatUGNOT(50))
	uassert.Equal(t, "1.500000 GNOT", FormatUGNOT(1500000))
	uassert.Equal(t, "-2.050000 GNOT", FormatUGNOT(-2050000))

	uassert.Equal(t, "33.33%", FormatBps(3333))
	uassert.Equal(t, "100.00%", FormatBps(10000))
	uassert.Equal(t, "0.05%", FormatBps(5))

	uassert.Equal(t, "[██████░░░░] 60%", ProgressBar(3, 5, 10))
	uassert.Equal(t, "[░░░░░░░░░░] 0%", ProgressBar(0, 0, 10))
}

func TestEdgeCasesTieBreakAndBounds(t *testing.T) {
	a := testutils.TestAddress("tie_a")
	b := testutils.TestAddress("tie_b")
	c := testutils.TestAddress("tie_c")

	// Negative amount rejected
	_, err := ComputeSplits(-1, []Recipient{{Address: a, Bps: 10000}})
	uassert.ErrorIs(t, err, ErrNegativeAmount)

	// Equal bps & equal remainder: earliest index receives the +1 ugnot deterministically.
	// 5000 / 2500 / 2500 splitting 2 ugnot -> remProds: 10000 (base 1, rem 0), 5000 (base 0, rem 5000), 5000 (base 0, rem 5000)
	// b and c tie on rem (5000) and bps (2500) -> b (index 1) wins over c (index 2).
	allocs, err := ComputeSplits(2, []Recipient{
		{Address: a, Bps: 5000, Role: "lead"},
		{Address: b, Bps: 2500, Role: "dev1"},
		{Address: c, Bps: 2500, Role: "dev2"},
	})
	urequire.NoError(t, err)
	uassert.Equal(t, int64(1), allocs[0].Amount)
	uassert.Equal(t, int64(1), allocs[1].Amount)
	uassert.Equal(t, int64(0), allocs[2].Amount)

	// Exceeding MaxRecipients (65 > 64) rejected
	tooMany := make([]Recipient, MaxRecipients+1)
	for i := 0; i < len(tooMany); i++ {
		tooMany[i] = Recipient{
			Address: testutils.TestAddress("r_" + string(rune('a'+i%26)) + "_" + string(rune('0'+i/26))),
			Bps:     100,
		}
	}
	uassert.ErrorIs(t, ValidateRecipients(tooMany), ErrTooManyRecipients)
}

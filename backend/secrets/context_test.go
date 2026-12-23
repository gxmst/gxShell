package secrets

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"testing"
)

func TestProtectContextCapturesCredentialsAndPreservesUsableValues(t *testing.T) {
	privateKey := "-----BEGIN OPENSSH PRIVATE KEY-----\ncanary-private-body\n-----END OPENSSH PRIVATE KEY-----"
	input := `{"base_url":"https://api.example.test","API_KEY":"key-canary-123","root_password":"root-canary","ubuntuPassword":"ubuntu-canary","password":"quote\"canary"}` +
		"\nAuthorization: Bearer header-canary\nDB_PASSWORD=mysql-canary\x00OTHER=normal\n" +
		"define('DB_PASSWORD', 'php-canary');\npostgres://db:url%40canary@localhost/db\n" + privateKey + "\nrepeat key-canary-123"
	captured := map[string]string{}
	output := ProtectContext(input, nil, func(label, value string) (string, error) {
		ref := fmt.Sprintf("secret://auto-%d", len(captured))
		captured[ref] = value
		return ref, nil
	})
	for _, value := range []string{"key-canary-123", "root-canary", "ubuntu-canary", `quote"canary`, "header-canary", "mysql-canary", "php-canary", "url@canary", privateKey} {
		found := false
		for _, saved := range captured {
			if saved == value {
				found = true
			}
		}
		if !found {
			t.Fatalf("credential was not captured: label for %q; output=%s", value, output)
		}
		if strings.Contains(output, value) {
			t.Fatalf("plaintext escaped: %q", value)
		}
	}
	if !strings.Contains(output, "https://api.example.test") || !strings.Contains(output, "Authorization: Bearer secret://") || !strings.Contains(output, "OTHER=normal") {
		t.Fatalf("non-secret context damaged: %s", output)
	}
}

func TestProtectContextReusesReferencesAndMasksEncodedKnownValues(t *testing.T) {
	value := "known-canary-password"
	ref := "secret://known-canary-password"
	input := value + " " + base64.StdEncoding.EncodeToString([]byte(value)) + " password=" + ref
	output := ProtectContext(input, map[string]string{value: ref}, func(string, string) (string, error) { t.Fatal("existing value was captured again"); return "", nil })
	if strings.Contains(output, base64.StdEncoding.EncodeToString([]byte(value))) || strings.Count(output, ref) != 3 {
		t.Fatalf("reference reuse: %s", output)
	}
	if again := ProtectContext(output, map[string]string{value: ref}, nil); again != output {
		t.Fatalf("protection is not idempotent: %s", again)
	}
}

func TestProtectContextStorageFailureAndTruncatedPEMFailClosed(t *testing.T) {
	input := "PASSWORD=failed-canary\n-----BEGIN RSA PRIVATE KEY-----\ntruncated-private-canary"
	output := ProtectContext(input, nil, func(string, string) (string, error) { return "", errors.New("storage unavailable") })
	if strings.Contains(output, "canary") || strings.Contains(output, "secret://") {
		t.Fatalf("failed capture exposed a value or unusable reference: %s", output)
	}
}

func TestProtectContextKubernetesStoresDecodedCredential(t *testing.T) {
	value := "kubernetes-canary"
	encoded := base64.StdEncoding.EncodeToString([]byte(value))
	for _, input := range []string{`{"kind":"Secret","data":{"custom-field":"` + encoded + `"}}`, "data:\n  custom-field: " + encoded + "\nkind: Secret\n"} {
		calls := 0
		output := ProtectContext(input, nil, func(label, raw string) (string, error) {
			calls++
			if raw != value {
				t.Error("stored base64 transport instead of actual credential")
			}
			return "secret://kube-key", nil
		})
		if calls != 1 || strings.Contains(output, encoded) || !strings.Contains(output, "secret://kube-key") {
			t.Fatalf("Kubernetes capture: %s", output)
		}
	}
}

func TestProtectContextKubernetesListsAndNestedSecrets(t *testing.T) {
	value := "kubernetes-list-canary"
	encoded := base64.StdEncoding.EncodeToString([]byte(value))
	secret := `{"kind":"Secret","data":{"custom-field":"` + encoded + `"},"stringData":{"custom-text":"` + value + `"}}`
	for _, input := range []string{
		`{"kind":"SecretList","items":[` + secret + `],"revision":9007199254740993}`,
		`{"kind":"List","items":[` + secret + `],"revision":9007199254740993}`,
		`{"result":` + secret + `,"revision":9007199254740993}`,
		`[` + secret + `,{"kind":"ConfigMap","data":{"ordinary":"cGxhaW4="},"revision":9007199254740993}]`,
	} {
		t.Run(input, func(t *testing.T) {
			calls := 0
			output := ProtectContext(input, nil, func(label, raw string) (string, error) {
				calls++
				if raw != value {
					t.Fatalf("stored transport encoding instead of credential: %q", raw)
				}
				return "secret://kube-list", nil
			})
			if calls != 1 || strings.Contains(output, encoded) || strings.Contains(output, value) || !json.Valid([]byte(output)) || !strings.Contains(output, "9007199254740993") {
				t.Fatalf("nested Kubernetes capture or metadata preservation failed: %s", output)
			}
			if strings.Contains(input, "ConfigMap") && !strings.Contains(output, "cGxhaW4=") {
				t.Fatal("ordinary ConfigMap data changed")
			}
			failed := ProtectContext(input, nil, func(string, string) (string, error) { return "", errors.New("storage unavailable") })
			if strings.Contains(failed, encoded) || strings.Contains(failed, value) || strings.Contains(failed, "secret://") {
				t.Fatal("failed nested capture leaked or returned an unusable reference")
			}
		})
	}
}

func TestProtectContextKubernetesYAMLListsAndDocuments(t *testing.T) {
	value := "yaml-kubernetes-canary"
	encoded := base64.StdEncoding.EncodeToString([]byte(value))
	secret := "apiVersion: v1\ndata:\n  opaque: " + encoded + "\nkind: Secret\nmetadata:\n  name: example\n"
	list := "apiVersion: v1\nitems:\n- " + strings.ReplaceAll(strings.TrimSuffix(secret, "\n"), "\n", "\n  ") + "\nkind: List\n"
	configMap := "apiVersion: v1\nkind: ConfigMap\ndata:\n  public: cHVibGlj\nmetadata:\n  revision: 9007199254740993\n"
	for _, input := range []string{
		list, strings.Replace(list, "kind: List", "kind: SecretList", 1),
		"result:\n  " + strings.ReplaceAll(strings.TrimSuffix(secret, "\n"), "\n", "\n  "),
		configMap + "---\n" + secret,
		"kind: 'Secret'\nstringData:\n  opaque: |\n    " + value + "\n",
		"{kind: \"Secret\", data: {opaque: " + encoded + "}}",
		"payload: &payload\n  opaque: " + encoded + "\nkind: Secret\ndata: *payload\n",
	} {
		t.Run(input, func(t *testing.T) {
			calls := 0
			known := map[string]string{}
			capture := func(label, raw string) (string, error) {
				calls++
				if raw != value && raw != value+"\n" {
					t.Fatalf("stored transport encoding or lost multiline value: %q", raw)
				}
				return "secret://yaml-kube", nil
			}
			output := ProtectContext(input, known, capture)
			if calls != 1 || strings.Contains(output, encoded) || strings.Contains(output, value) || !strings.Contains(output, "secret://yaml-kube") {
				t.Fatalf("YAML Secret escaped protection: calls=%d output=%s", calls, output)
			}
			if strings.Contains(input, "ConfigMap") && (!strings.Contains(output, "cHVibGlj") || !strings.Contains(output, "9007199254740993")) {
				t.Fatal("non-secret document or integer precision changed")
			}
			if again := ProtectContext(output, known, capture); again != output || calls != 1 {
				t.Fatal("YAML protection changed an existing reference or recaptured it")
			}
			failed := ProtectContext(input, nil, func(string, string) (string, error) { return "", errors.New("storage unavailable") })
			if strings.Contains(failed, encoded) || strings.Contains(failed, value) || strings.Contains(failed, "secret://") {
				t.Fatal("failed YAML capture exposed a value or unusable reference")
			}
		})
	}
	if output := ProtectContext(configMap, nil, nil); output != configMap {
		t.Fatal("unrelated YAML was reformatted or treated as a Secret")
	}
}

func TestProtectContextMalformedKubernetesYAMLIsWithheld(t *testing.T) {
	input := "kind: Secret\ndata:\n  opaque: malformed-canary\nitems: ["
	output := ProtectContext(input, nil, func(string, string) (string, error) {
		t.Fatal("malformed document must not produce a usable credential")
		return "", nil
	})
	if strings.Contains(output, "canary") || !strings.Contains(output, "withheld") {
		t.Fatalf("malformed Secret was not withheld: %s", output)
	}
}

func TestProtectContextKubernetesYAMLScalarAliasDoesNotExposeAnchor(t *testing.T) {
	input := "value: &value cGFzcw==\nkind: Secret\ndata:\n  opaque: *value\n"
	output := ProtectContext(input, nil, func(label, value string) (string, error) {
		if value != "pass" {
			t.Fatalf("scalar alias did not decode its credential: %q", value)
		}
		return "secret://aliased-value", nil
	})
	if strings.Contains(output, "cGFzcw==") || strings.Contains(output, "pass") || !strings.Contains(output, "secret://aliased-value") {
		t.Fatalf("alias anchor exposed its encoded credential: %s", output)
	}
}

func TestProtectContextTruncatedQuotedPasswordIsMaskedWithoutCapture(t *testing.T) {
	output := ProtectContext(`{"password":"unfinished-canary`, nil, func(string, string) (string, error) {
		t.Fatal("incomplete value must not be saved as a usable credential")
		return "", nil
	})
	if strings.Contains(output, "canary") || !strings.Contains(output, "<redacted>") {
		t.Fatalf("truncated credential escaped: %s", output)
	}
}

func TestProtectContextScansNestedLogStringsAndPreservesEscapedKeyValues(t *testing.T) {
	privateKey := "-----BEGIN PRIVATE KEY-----\nbody-canary\n-----END PRIVATE KEY-----"
	input := `{"command":"API_KEY=embedded-canary","message":"password=\"quoted-canary\"","counter":9007199254740993,"private_key":` + strconv.Quote(privateKey) + `}`
	saved := map[string]bool{}
	output := ProtectContext(input, nil, func(label, value string) (string, error) { saved[value] = true; return "secret://nested-key", nil })
	for _, value := range []string{"embedded-canary", "quoted-canary", privateKey} {
		if !saved[value] {
			t.Errorf("nested credential was not decoded/captured: %q", value)
		}
	}
	if !json.Valid([]byte(output)) || strings.Contains(output, "canary") || !strings.Contains(output, "9007199254740993") {
		t.Fatalf("nested protection corrupted metadata or leaked: %s", output)
	}
}

func TestProtectContextOversizedValueRemainsMaskedAcrossBatch(t *testing.T) {
	value := strings.Repeat("oversized-canary", 5000)
	known := map[string]string{}
	ProtectContext("PASSWORD="+value, known, func(string, string) (string, error) {
		t.Fatal("oversized credential should not be stored")
		return "", nil
	})
	if output := ProtectContext(value, known, nil); strings.Contains(output, "canary") {
		t.Fatal("unsupported value leaked through an unlabeled duplicate")
	}
}

func TestProtectContextCommonCredentialFieldsKeepWorkingDirectory(t *testing.T) {
	input := "PWD=/srv/app\nOLDPWD=/root\nAWS_SECRET_ACCESS_KEY=aws-canary\nroot_pwd=root-canary\n" + `{"auth":"docker-canary"}`
	values := map[string]bool{}
	output := ProtectContext(input, nil, func(label, value string) (string, error) { values[value] = true; return "secret://common-key", nil })
	if !strings.Contains(output, "PWD=/srv/app") || !strings.Contains(output, "OLDPWD=/root") {
		t.Fatal("working directory was mistaken for a password")
	}
	for _, value := range []string{"aws-canary", "root-canary", "docker-canary"} {
		if !values[value] || strings.Contains(output, value) {
			t.Errorf("common credential field escaped: %q", value)
		}
	}
}

func TestProtectContextAcceptsCredentialLikeKey(t *testing.T) {
	stableValue := strings.Repeat("A1_", 8)
	captured := ""
	output := ProtectContext("key="+stableValue, nil, func(_ string, raw string) (string, error) {
		captured = raw
		return "secret://test-key", nil
	})
	if captured != stableValue || !strings.Contains(output, "secret://test-key") {
		t.Fatalf("credential-like key was not captured: value=%q output=%s", captured, output)
	}
	if got := ProtectContext("key=ordinary-value", nil, nil); got != "key=ordinary-value" {
		t.Fatalf("ordinary key was changed: %s", got)
	}
}

func TestProtectContextKeepsOperationalContext(t *testing.T) {
	for _, input := range []string{
		"UI_PASSWORD= UI_ADDR=127.0.0.1:39117 ./syncer",
		"DB_PASSWORD=\nDB_HOST=localhost",
		"--password= --listen=:8080",
		"level=debug message=\"unfinished line",
		"PWD=/srv/app\nOLDPWD=/root\nPRIVATE_KEY=~/.ssh/id_ed25519",
		"token_count=2048 token_file=/tmp/auth secret_path=C:\\keys\\key",
		"access_token = get_access_token_v2\nsecret: env.SECRET_V2",
		"api_key = getAPIKey()\npassword=$DB_PASSWORD\ntoken=${ACCESS_TOKEN}",
		"internal/auth/token.go:L643-669\njsonwebtoken=9.2.0-beta1",
		"token=1e-8*435M\naccess_token_expires_at=2026-08-30T11:44:31Z",
		"token 是 expired，密码是什么？RSA 密钥为 2048 位",
		"key=human-readable-description auth=kerberos",
		"token := getAccessToken()\npassword == input\napi_key = os.Getenv(\"KEY\")",
		"password=\"{{ .Values.rootPassword }}\" token={{ .Token }}",
		"credential=$CREDENTIAL\nsecret=$ENV_SECRET",
		"token: secret://sk-" + strings.Repeat("x", 24),
		"token: secret://dev-sk-" + strings.Repeat("x", 24),
		"mysql -P3306 -p dbname ; ssh -p2222 example.test",
		"{\"authorization\":\"Bearer $API_KEY\",\"token\":\"$TOKEN\"}",
		"UI_PASSWORD= UI_TOKEN= UI_KEY=",
	} {
		known := map[string]string{}
		got := ProtectContext(input, known, func(label, value string) (string, error) {
			t.Errorf("%q incorrectly captured as a credential in %q", label, input)
			return "secret://unexpected", nil
		})
		if got != input || len(known) != 0 {
			t.Errorf("unrelated data changed: %q -> %q", input, got)
		}
	}
}

func TestProtectContextProtectsOnlyTheCredential(t *testing.T) {
	for _, test := range []struct{ prefix, value, suffix string }{
		{"DB_PASS=", "four", " HOST=localhost"},
		{"password=", "MySecretPass1", ""},
		{"password=", "pass_word_42", ""},
		{"password=", "12345e67", ""},
		{"password=", "1.2.3", ""},
		{"password=", "private", ""},
		{"password=", "pass", ""},
		{"UI_PASSWORD= UI_TOKEN=", "opaque_token_123", " HOME=/root"},
		{"status: command=\"PASSWORD=", "nested-sample", "\""},
		{"--password '", "phrase with spaces", "' --dry-run"},
		{"mysql -u root -p'", "phrase with spaces", "' db"},
		{"password := \"", "demo-secret", "\""},
		{"token = ", "encoded444=", ""},
		{"secret=", "fresh/3+56", ""},
		{"DB_PASSWORD=", "$(cat)-literal", ""},
		{"Authorization: Bearer ", "myToken123", "\nAccept: application/json"},
		{"Proxy-Authorization: Basic ", base64.StdEncoding.EncodeToString([]byte("example:fixture")), ""},
		{"redis://:", "redis-sample", "@localhost/0"},
		{"url=https://example.test/path?token=", "query-sample", "&limit=10"},
		{"服务器密码是 ", "Test9ab", "，请保管好。"},
		{"访问令牌：", "zh-sample-4", "。"},
		{"export API_KEY = ", base64.StdEncoding.EncodeToString([]byte("local-fixture")), ""},
	} {
		t.Run(test.prefix+test.value, func(t *testing.T) {
			const ref = "secret://example"
			known := map[string]string{}
			calls := 0
			capture := func(label, value string) (string, error) {
				calls++
				if value != test.value {
					t.Errorf("captured wrong value for %q: %q", label, value)
				}
				return ref, nil
			}
			got := ProtectContext(test.prefix+test.value+test.suffix, known, capture)
			want := test.prefix + ref + test.suffix
			if got != want || calls != 1 {
				t.Fatalf("got %q (%d captures), want %q", got, calls, want)
			}
			if next := ProtectContext(got, known, capture); next != got || calls != 1 {
				t.Fatalf("second pass changed reference: %q, %d captures", next, calls)
			}
		})
	}
}

func TestProtectContextKnownValuesRespectShortWordAndReferenceBoundaries(t *testing.T) {
	known := map[string]string{"a": "secret://a", "pass": "secret://pass", "123": "secret://code", "redacted": "secret://mask"}
	input := "password=pass status=passed data=a id=1234 (123) secret://a <redacted>"
	want := "password=secret://pass status=passed data=secret://a id=1234 (secret://code) secret://a <redacted>"
	if got := ProtectContext(input, known, nil); got != want {
		t.Fatalf("a short secret damaged operational context: %s", got)
	}
}

func TestProtectContextJSONExplicitCredentialsAndReferences(t *testing.T) {
	input := "{\"authorization\":\"Bearer myToken123\",\"password\":\"user_password_123\",\"密码\":\"demo123\",\"token_count\":42}"
	known := map[string]string{}
	output := ProtectContext(input, known, func(label, value string) (string, error) {
		return fmt.Sprintf("secret://test-%d", len(known)), nil
	})
	var got map[string]any
	if err := json.Unmarshal([]byte(output), &got); err != nil {
		t.Fatal(err)
	}
	if len(known) != 3 || got["authorization"] != "Bearer "+known["myToken123"] || got["password"] != known["user_password_123"] || got["密码"] != known["demo123"] || got["token_count"] != float64(42) {
		t.Fatalf("structured credentials changed shape: %s", output)
	}
}

func TestProtectContextKeepsFormattingOfUnchangedJSON(t *testing.T) {
	input := " {\n  \"token_count\" : 512, \"auth\": \"kerberos\", \"key\": \"name\", \"url\": \"https://example.test\"\n }\n"
	if got := ProtectContext(input, nil, nil); got != input {
		t.Fatalf("changed layout of an ordinary document: %q", got)
	}
	duplicate := `{"message":"password=` + strings.Repeat("sample", 2) + `","message":"ok"}`
	if got := ProtectContext(duplicate, nil, nil); strings.Contains(got, "sample") || !json.Valid([]byte(got)) {
		t.Fatalf("duplicate field leaked or corrupted JSON: %s", got)
	}
}

func TestProtectContextNeverStoresPartialValues(t *testing.T) {
	for _, input := range []string{
		`password="incomplete-sample\`,
		`password="incomplete-sample\"`,
		`{"private_key":"-----BEGIN PRIVATE KEY-----\nincomplete-sample"}`,
	} {
		got := ProtectContext(input, nil, func(label, value string) (string, error) {
			t.Fatal("stored an incomplete credential")
			return "", nil
		})
		if strings.Contains(got, "sample") || !strings.Contains(got, "redacted") {
			t.Fatalf("partial credential exposed: %q", got)
		}
	}
}

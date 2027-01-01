# Input is pkgin avail. Both the closure probe and installer need the
# complete package name for the active architecture and quarterly catalog.
$1 ~ /^nodejs-24[.][0-9.]+(nb[0-9]+)?$/ { pkg = $1; matches++ }
END {
  if (matches != 1) {
    print "guest: expected one pkgsrc Node 24 package, found " matches + 0 > "/dev/stderr"
    exit 1
  }
  print pkg
}
